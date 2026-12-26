import type { RoundtableOptions, RoundtableResult } from './api-types'
import type { LoadedRoundtable } from './config'
import type { RunState } from './record'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { defaultOutDir, loadRoundtable, RoundtableConfigError } from './config'
import { outputFrom } from './engine'
import { eventBuffer } from './events'
import { judgeAttempt } from './judgment'
import { isoLocal, makeRunId, RECORD_SCHEMA, writeJson, writeText } from './record'
import { authorizeTurns, inputFingerprint, loadSnapshot } from './recovery'
import { runLoop, writeOutputs } from './runner-loop'

function readTopic(topic: string | undefined): string | undefined {
  return typeof topic === 'string' && topic.trim()
    ? topic.trim()
    : undefined
}

function toContextList(context: string | string[] | undefined): string[] {
  if (context === undefined || context === null)
    return []
  if (typeof context === 'string') {
    return context.trim()
      ? [
          context.trim()
        ]
      : []
  }
  if (!Array.isArray(context))
    throw new RoundtableConfigError('context must be a string or an array of strings')
  return context.map((item, index) => {
    if (typeof item !== 'string')
      throw new RoundtableConfigError(`context[${index}] must be a string`)
    return item.trim()
  }).filter(Boolean)
}

function assertTools(loaded: LoadedRoundtable, options: RoundtableOptions): void {
  for (const seat of loaded.seats.filter(item => item.enabled)) {
    for (const name of seat.seat.tools) {
      if (!options.tools?.[name]) {
        throw new RoundtableConfigError(`Seat ${seat.id} requests tool "${name}" but no handler was registered`)
      }
    }
  }
}

function makeContext(
  loaded: LoadedRoundtable,
  state: RunState,
  runDir: string,
  options: RoundtableOptions,
  now: () => number
): import('./runner-loop').RunnerContext {
  const events = eventBuffer(state, options, loaded)
  let tail = Promise.resolve()
  const current = state.attempts.find(item => item.attempt === state.attempt)
  return {
    loaded,
    events,
    state,
    runDir,
    options,
    persist() {
      const snapshot = structuredClone(state)
      const notify = events.drain()
      tail = tail.then(() => writeJson(join(runDir, 'state.json'), snapshot)).then(notify)
      return tail
    },
    writeArtifact: async (relativePath, content) => {
      await writeText(join(runDir, relativePath), content)
      return new TextEncoder().encode(content).byteLength
    },
    startedAt: Date.parse(current?.startedAt ?? state.startedAt),
    now,
    stamp: () => isoLocal(new Date(now()))
  }
}

function initialState(runId: string, loaded: LoadedRoundtable, options: RoundtableOptions, now: () => number): RunState {
  const startedAtMs = now()
  return {
    startedAtMs,
    schema: RECORD_SCHEMA,
    runId,
    status: 'running',
    attempt: 1,
    startedAt: isoLocal(new Date(startedAtMs)),
    topic: readTopic(options.topic),
    brief: options.brief?.trim() || undefined,
    context: toContextList(options.context),
    pool: [],
    attempts: [],
    usage: { input: 0, output: 0 },
    fingerprint: loaded.fingerprint
  }
}

export async function runRoundtable(options: RoundtableOptions): Promise<RoundtableResult> {
  const now = options.now ?? (() => Date.now())
  const loaded = await loadRoundtable({ configDir: options.configDir, proposal: options.proposal })
  assertTools(loaded, options)
  const outDir = resolve(options.outDir ?? defaultOutDir())
  await mkdir(outDir, { recursive: true })
  let runId = options.runId ?? makeRunId()
  if (!/^[\w-][\w.-]*$/.test(runId))
    throw new RoundtableConfigError('Invalid runId')
  try {
    await mkdir(join(outDir, runId))
  }
  catch (error) {
    if (options.runId || (error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw error
    runId += `-${crypto.randomUUID()}`
    await mkdir(join(outDir, runId))
  }
  const runDir = join(outDir, runId)
  const state = initialState(runId, loaded, options, now)
  state.inputFingerprint = inputFingerprint(options, state)
  return runLoop(makeContext(loaded, state, runDir, options, now))
}

export interface ResumeOptions extends Omit<RoundtableOptions, 'outDir' | 'topic'> {
  runDir: string
  retryTurns?: readonly string[]
  topic?: string
}

export async function resumeRoundtable(options: ResumeOptions): Promise<RoundtableResult> {
  const runDir = resolve(options.runDir)
  const now = options.now ?? Date.now
  const { loaded, state } = await loadSnapshot(options)
  assertTools(loaded, options)
  authorizeTurns(state, options.retryTurns)
  if (!state.topic)
    state.topic = readTopic(options.topic)
  const context = makeContext(loaded, state, runDir, { ...options, topic: state.topic }, now)
  if (state.status !== 'running') {
    if (!state.finishedAt)
      state.finishedAt = context.stamp()
    return writeOutputs(context)
  }
  const prior = state.attempts.find(item => item.attempt === state.attempt)
  if (prior?.aborted) {
    state.status = 'aborted'
    state.finishedAt = context.stamp()
    return writeOutputs(context)
  }
  const elapsed = context.now() - context.startedAt
  const remaining = loaded.table.durationMs - elapsed
  if (remaining <= 0) {
    state.reason = 'deadline'
    context.events.emit({ type: 'meeting.resumed', fingerprint: state.fingerprint, remainingMs: 0 })
    options.onProgress?.('roundtable: 剩余时间为 0，直接进入裁决')
    const attempt = state.attempts.find(item => item.attempt === state.attempt)
    if (attempt) {
      attempt.statements = state.pool
      state.output = outputFrom(state.pool, loaded.table.outputFields, loaded.table.outputStrategy)
      attempt.finishedAt = context.stamp()
      const verdict = judgeAttempt(loaded, attempt.statements)
      attempt.verdict = verdict
      state.status = verdict.passed ? 'passed' : 'rejected'
      state.finishedAt = context.stamp()
    }
    else {
      state.status = 'failed'
      state.error = '没有可续跑的轮次'
      state.finishedAt = context.stamp()
    }
    return writeOutputs(context)
  }
  options.onProgress?.(`roundtable: 续跑第 ${state.attempt} 轮，剩余 ${Math.ceil(remaining / 1000)} 秒`)
  return runLoop(context, { pool: state.pool ?? [], startedAt: context.startedAt })
}

export async function validateRoundtable(options: { configDir: string }): Promise<{ ok: true } | { ok: false, message: string }> {
  try {
    await loadRoundtable(options)
    return { ok: true }
  }
  catch (error) {
    return {
      ok: false,
      message: error instanceof Error
        ? error.message
        : String(error)
    }
  }
}
