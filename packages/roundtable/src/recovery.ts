import type { RunState } from './record'
import type { ResumeOptions } from './runner'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { loadRoundtable, RoundtableConfigError } from './config'
import { buildRecord, RECORD_SCHEMA } from './record'
import { summaryOf } from './summary'

export function inputFingerprint(options: Omit<ResumeOptions, 'runDir'>, state: RunState) {
  const env = options.env ?? process.env
  const provider = options.ai?.provider
  const context = options.context ?? state.context
  const values = {
    topic: (options.topic ?? state.topic)?.trim(),
    brief: (options.brief ?? state.brief)?.trim(),
    context: (Array.isArray(context)
      ? context
      : [context]).map(s => s.trim()).filter(Boolean),
    provider: typeof provider === 'object'
      ? [provider.id, provider.baseUrl]
      : provider ?? env.AI_TEXT_PROVIDER,
    model: options.ai?.model ?? (typeof provider === 'object'
      ? provider.model
      : env.AI_TEXT_MODEL),
    version: options.inputVersion,
    proposal: options.proposal?.parameters,
    tools: Object.entries(options.tools ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([id, t]) => [id, t.parameters, t.description])
  }
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export async function loadSnapshot(options: ResumeOptions) {
  const loaded = await loadRoundtable({ configDir: options.configDir, proposal: options.proposal })
  let state: RunState
  try {
    state = JSON.parse(await readFile(join(options.runDir, 'state.json'), 'utf8'))
    if (!state || ![2, RECORD_SCHEMA].includes(state.schema)
      || !Array.isArray(state.attempts) || !Array.isArray(state.pool)
      || ![
        'running',
        'passed',
        'rejected',
        'failed',
        'aborted'
      ].includes(state.status)
      || !Number.isFinite(Date.parse(state.startedAt))
      || (state.schema === RECORD_SCHEMA && !state.inputFingerprint)) {
      throw new Error('Invalid checkpoint')
    }
  }
  catch {
    throw new RoundtableConfigError(`No resumable state.json in ${options.runDir}`)
  }
  if (state.fingerprint !== loaded.fingerprint)
    throw new RoundtableConfigError('Rules changed since this run started; open a new meeting instead of resuming')
  if (state.inputFingerprint && (state.inputFingerprint !== inputFingerprint(options, state)
    || state.inputFingerprint !== inputFingerprint({
      ...options,
      topic: state.topic,
      brief: state.brief,
      context: state.context
    }, state))) {
    throw new RoundtableConfigError('Meeting input or AI settings changed')
  }
  if (options.proposal && state.pool.some(line => line.submission && !options.proposal!.validate(line.submission)))
    throw new RoundtableConfigError('Saved output no longer passes validation')
  return { loaded, state }
}

export async function inspectRoundtable(options: ResumeOptions) {
  const { loaded, state } = await loadSnapshot(options)
  if (state.pending?.length) {
    const pending = state.pending.map(turn => ({
      turnId: turn.id,
      seatId: turn.seatId,
      requestIds: turn.requests.map(r => r.id)
    }))
    return { status: 'blocked', pending } as const
  }
  if (state.status === 'running')
    return { status: 'resumable' } as const
  const record = buildRecord(state, loaded.table.title)
  return {
    status: 'completed',
    summary: summaryOf(record, state, loaded)
  } as const
}

/** Confirmation covers just the interrupted turns in this snapshot, never a later attempt. */
export function authorizeTurns(state: RunState, retry: readonly string[] = []) {
  if (!state.pending?.length)
    return
  const missing = state.pending.filter(turn => !retry.includes(turn.id))
  if (missing.length)
    throw new RoundtableConfigError(`Unconfirmed paid turns: ${missing.map(t => t.id).join(', ')}`)
  const recovered = state.recovered ??= { requests: 0, unknown: false }
  for (const turn of state.pending) {
    recovered.requests += turn.requests.length
    recovered.unknown ||= !turn.requests.length
    for (const event of turn.requests) {
      if (event.type !== 'completed' || event.input === undefined || event.output === undefined)
        recovered.unknown = true
      if (event.type === 'completed') {
        state.usage.input += event.input ?? 0
        state.usage.output += event.output ?? 0
      }
    }
  }
  state.pending = []
}
