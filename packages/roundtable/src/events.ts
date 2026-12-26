import type { RoundtableOptions } from './api-types'
import type { LoadedRoundtable } from './config'
import type { Statement } from './prompt'
import type { RunState } from './record-types'
import type { MeetingSummary } from './summary'
import { outputFrom } from './engine/discussion-statements'
import { spoken } from './summary'
import { readVerdict } from './verdict'

export type EventDetails
  = | { type: 'meeting.started' | 'meeting.resumed', fingerprint: string, remainingMs: number }
    | { type: 'seat.started', seatId: string }
    | { type: 'seat.finished', seatId: string, reason: string }
    | { type: 'statement.completed' | 'statement.failed', seatId: string, statementId: string, statementCount: number }
    | { type: 'tool.completed', seatId: string, name: string, callId: string }
    | { type: 'output.submitted', seatId: string, statementId: string, accepted: boolean }
    | { type: 'meeting.completed', status: string, reason: string, metrics: MeetingSummary['metrics'] }

export type RoundtableEvent = EventDetails & { runId: string, attempt: number, sequence: number, at: string }

export function eventBuffer(state: RunState, options: RoundtableOptions, loaded: LoadedRoundtable) {
  const pending: RoundtableEvent[] = []
  function emit(details: EventDetails) {
    state.sequence = (state.sequence ?? 0) + 1
    pending.push({
      ...details,
      runId: state.runId,
      attempt: state.attempt,
      sequence: state.sequence,
      at: new Date().toISOString()
    })
  }
  function statement(s: Statement) {
    const ids = { seatId: s.seat, statementId: s.id! }
    for (const tool of s.toolCalls ?? []) {
      emit({
        type: 'tool.completed',
        seatId: s.seat,
        name: tool.name,
        callId: tool.id
      })
    }
    if (spoken(s) || s.status !== 'completed') {
      emit({
        ...ids,
        type: spoken(s)
          ? 'statement.completed'
          : 'statement.failed',
        statementCount: state.pool.filter(line => line.seat === s.seat && spoken(line)).length
      })
    }
    if (s.submission || readVerdict(s.structured).output || s.failureKind === 'invalid-proposal') {
      const { outputFields, outputStrategy } = loaded.table
      emit({
        type: 'output.submitted',
        ...ids,
        accepted: Boolean(s.submission || outputFrom([s], outputFields, outputStrategy))
      })
    }
  }
  function drain() {
    const items = pending.splice(0)
    return () => {
      for (const item of items)
        options.onEvent?.(item)
    }
  }
  return { emit, statement, drain }
}
