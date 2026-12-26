import type { Seat } from '../seat'
import type { CallContext, CallOutcome, SeatCallContext, TextCaller } from './call'
import { isAiError } from '@ci-kit/ai'

/** Kinds that may succeed later without changing anything, per the contract. */
const RETRYABLE_KINDS = new Set(['quota', 'server', 'network', 'output'])

export function describeError(error: unknown): { text: string, kind?: string, retryable: boolean } {
  if (isAiError(error)) {
    return {
      // `describe()` is the log-safe line; provider bodies can echo the prompt.
      text: error.describe(),
      kind: error.kind,
      retryable: error.retryable
    }
  }
  if (error instanceof Error) {
    return { text: error.message, retryable: false }
  }
  return {
    text: String(error),
    retryable: false
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function seatResponse(result: Awaited<ReturnType<TextCaller>>, context: CallContext, turn: SeatCallContext, elapsed: () => number): CallOutcome {
  const structured = turn.canFinish ? result.structured : undefined
  if (context.proposal && structured?.output !== undefined && !context.proposal.validate(structured.output)) {
    return {
      ok: false,
      fatal: false,
      retryable: false,
      kind: 'invalid-proposal',
      content: '',
      error: 'Invalid proposal',
      durationMs: elapsed(),
      model: result.model,
      usage: result.usage,
      requests: result.metrics?.requests,
      usageComplete: result.metrics?.usageComplete,
      toolCalls: result.toolCalls
    }
  }
  const closingSpeech = structured?.speech
  const speech = result.value.trim() || (typeof closingSpeech === 'string'
    ? closingSpeech.trim()
    : '')
  return {
    ok: true,
    content: speech,
    structured: { ...structured, speech, finished: structured !== undefined },
    toolCalls: result.toolCalls,
    model: result.model,
    usage: result.usage,
    requests: result.metrics?.requests,
    usageComplete: result.metrics?.usageComplete,
    durationMs: elapsed(),
    fatal: false,
    retryable: false
  }
}

export function seatFailure(error: unknown, seat: Seat, elapsed: () => number): CallOutcome {
  const described = describeError(error)
  return {
    ok: false,
    content: isAiError(error)
      ? error.rawReply ?? ''
      : '',
    durationMs: elapsed(),
    error: described.text,
    ...(isAiError(error) && {
      usage: error.usage,
      requests: error.metrics?.requests,
      usageComplete: error.metrics?.usageComplete
    }),
    kind: described.kind,
    fatal: seat.seat.fallback === 'abort',
    retryable: described.kind !== undefined && RETRYABLE_KINDS.has(described.kind) && described.retryable
  }
}
