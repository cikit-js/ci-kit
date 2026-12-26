import type { LoadedRoundtable } from './config'
import type { Statement } from './prompt'
import type { RoundtableRecord, RunState } from './record-types'
import { outputFrom } from './engine/discussion-statements'
import { speakingFor } from './policy'
import { readVerdict } from './verdict'

export function spoken(s: Statement) {
  if (s.status !== 'completed')
    return ''
  if (s.speech !== undefined)
    return s.speech.trim()
  const content = s.content.trim()
  if (content.startsWith('{')) {
    try {
      const parsed = JSON.parse(content)
      if ('speech' in parsed) {
        return typeof parsed.speech === 'string'
          ? parsed.speech.trim()
          : ''
      }
    }
    catch {}
  }
  return content
}

export function extractConversation(record: RoundtableRecord) {
  return record.statements.flatMap((s, i) => {
    const content = spoken(s)
    return content
      ? [
          {
            id: s.id ?? `${record.attempts}-${i + 1}`,
            seatId: s.seat,
            name: s.name,
            role: s.role,
            content,
            finished: s.finished ?? readVerdict(s.structured).finished ?? false
          }
        ]
      : []
  })
}

export function extractFailures(record: RoundtableRecord) {
  return record.statements.filter(s => s.status !== 'completed').map(s => ({
    seatId: s.seat,
    name: s.name,
    role: s.role,
    reason: s.failureKind ?? s.status
  }))
}

export function extractOutput(record: RoundtableRecord) {
  if (record.output || record.schema >= 3)
    return record.output
  const fields = Object.create(null)
  for (const s of record.statements)
    Object.assign(fields, readVerdict(s.structured).output)
  return outputFrom(record.statements, fields)
}

export function summaryOf(record: RoundtableRecord, state: RunState, loaded: LoadedRoundtable) {
  const conversation = extractConversation(record)
  const all = state.attempts.flatMap(a => a.statements)
  const output = extractOutput(record)
  const submission = loaded.table.outputStrategy === 'single' && output
    ? record.statements.findLast(s => outputFrom([s], loaded.table.outputFields, 'single'))
    : record.statements.findLast(s => s.status === 'completed' && s.submission)
  const seats = loaded.seats.filter(seat => seat.enabled).map((seat) => {
    const { minStatements } = speakingFor(seat, loaded.table.discussion)
    const prior = record.statements.filter(s => s.seat === seat.id)
    const last = prior.at(-1)
    const statements = prior.filter(spoken).length
    return {
      seatId: seat.id,
      name: seat.identity.name,
      statements,
      belowMinimum: statements < minStatements,
      reason: last?.endReason ?? (last?.finished
        ? 'finished'
        : last?.status === 'failed'
          ? 'failed'
          : state.reason ?? 'idle')
    }
  })
  return {
    status: record.status,
    reason: state.reason ?? record.status,
    conversation,
    seats,
    failures: extractFailures(record),
    ...(output && { output }),
    ...(submission?.submission && { submission: submission.submission }),
    ...(submission?.id && {
      submittedBy: { seatId: submission.seat, statementId: submission.id }
    }),
    metrics: {
      requests: all.every(s => s.requests !== undefined)
        ? all.reduce((sum, s) => sum + s.requests!, state.recovered?.requests ?? 0)
        : null,
      statements: all.filter(spoken).length,
      toolCalls: all.reduce((sum, s) => sum + (s.toolCalls?.length ?? 0), 0),
      inputTokens: record.usage.input,
      outputTokens: record.usage.output,
      usageComplete: !state.recovered?.unknown && all.every(s => s.usageComplete === true),
      durationMs: state.durationMs ?? Math.max(0, Date.parse(record.finishedAt) - Date.parse(record.startedAt))
    }
  }
}

export type MeetingSummary = ReturnType<typeof summaryOf>
