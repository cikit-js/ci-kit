import type { Seat } from '../seat'
import type { CallOutcome, SeatCallContext } from './call'
import type { SeatLoopState } from './discussion-seat'
import { speakingFor } from '../policy'
import { spoken } from '../summary'
import { callSeat } from './call'

export function turnFor(seat: Seat, state: SeatLoopState, opening: boolean, remainingMs: number) {
  const { table } = state.loaded
  const policy = speakingFor(seat, table.discussion)
  const prior = state.pool.filter(s => s.seat === seat.id)
  const statementCount = prior.filter(spoken).length
  const turn: SeatCallContext = {
    seatId: seat.id,
    seatName: seat.identity.name,
    role: seat.role,
    attempt: state.options.attempt ?? 1,
    requestCount: prior.every(s => s.requests !== undefined)
      ? prior.reduce((n, s) => n + s.requests!, 0)
      : undefined,
    statementCount,
    canFinish: statementCount >= policy.minStatements,
    isOpening: opening,
    remainingMs
  }
  const hints = [
    statementCount ? policy.subsequent : policy.first,
    turn.canFinish && policy.closing
  ].filter(Boolean)
  const controller = opening
    ? new AbortController()
    : undefined
  const execute = (prompt: string) => callSeat(seat, [prompt, ...hints].join('\n\n'), {
    ...state.options,
    signal: controller?.signal,
    turn,
    mode: table.mode,
    reasoningEffort: state.effort,
    tableBody: table.body,
    outputFields: table.outputFields
  })
  return { turn, policy, execute, controller }
}

/** An opening timeout releases the other seats without inserting a late line. */
export async function waitForOpening(promise: Promise<CallOutcome>, ms: number, controller: AbortController) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<CallOutcome>((resolve) => {
      timer = setTimeout(resolve, ms, {
        ok: false,
        content: '',
        kind: 'opening-timeout',
        error: 'Opening timed out',
        retryable: false,
        fatal: false,
        durationMs: ms
      })
    })
    const result = await Promise.race([promise, timeout])
    if (result.kind === 'opening-timeout')
      controller.abort()
    return result
  }
  finally {
    clearTimeout(timer)
  }
}
