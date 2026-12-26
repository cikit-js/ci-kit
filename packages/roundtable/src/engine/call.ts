import type { JsonSchema, ReasoningEffort, ToolExecution } from '@ci-kit/ai'
import type { MeetingMode } from '../policy'
import type { Seat } from '../seat'
import type { Usage } from './discussion'
import { text as aiText } from '@ci-kit/ai'
import { seatFailure, seatResponse } from './seat-outcome'
import { seatRequest } from './seat-request'

export { describeError, isAbortError } from './seat-outcome'

/** The AI call the engine depends on; injectable so discussions can be tested offline. */
export type TextCaller = typeof aiText

export interface SeatCallContext {
  seatId: string
  seatName: string
  role: string
  attempt: number
  statementCount: number
  requestCount?: number
  canFinish: boolean
  isOpening: boolean
  remainingMs: number
}

export type SeatCaller = (request: Parameters<TextCaller>[0], context: SeatCallContext) => ReturnType<TextCaller>

export interface ToolExecutionContext {
  seatId: string
  seatName: string
  role: string
  callId: string
}

/** A project-owned, read-only operation exposed to an allowed seat. */
export interface RoundtableTool {
  name: string
  description: string
  parameters: JsonSchema
  execute: (argumentsValue: unknown, context: ToolExecutionContext) => Promise<unknown> | unknown
}

/** The parts of engine options that affect a single call. */
export interface CallContext {
  env?: NodeJS.ProcessEnv
  callText?: SeatCaller
  proposal?: import('../api-types').ProposalContract
  signal?: AbortSignal
  /** Explicit transport retries replace the legacy outer retry. */
  transportRetries?: number
  turn?: SeatCallContext
  mode?: MeetingMode
  now?: () => number
  /** How hard thinking models should think; `undefined` keeps the provider default. */
  reasoningEffort?: ReasoningEffort
  /** The meeting's own rules from `table.md`, carried into the system prompt. */
  tableBody?: string
  /** The fields this table declared; drives the reply schema. */
  outputFields?: Record<string, string>
  /** Project-owned tools keyed by their configured name. */
  tools?: Record<string, RoundtableTool>
}

export interface CallOutcome {
  ok: boolean
  content: string
  structured?: unknown
  error?: string
  kind?: string
  fatal: boolean
  retryable: boolean
  model?: string
  usage?: Usage
  requests?: number
  usageComplete?: boolean
  durationMs: number
  toolCalls?: ToolExecution[]
}

/** Make one turn. A discussion decides whether a second turn is safe. */
export async function callSeat(seat: Seat, prompt: string, context: CallContext): Promise<CallOutcome> {
  const turn = context.turn ?? {
    seatId: seat.id,
    seatName: seat.identity.name,
    role: seat.role,
    attempt: 1,
    statementCount: 0,
    requestCount: 0,
    canFinish: true,
    isOpening: false,
    remainingMs: Infinity
  }
  const started = context.now?.() ?? Date.now()
  const call = context.callText ?? aiText
  const elapsed = (): number => (context.now?.() ?? Date.now()) - started
  try {
    const prepared = seatRequest(seat, prompt, context, turn, elapsed)
    if (!('request' in prepared))
      return prepared
    context.signal?.throwIfAborted()
    const result = await call(prepared.request, turn)
    return seatResponse(result, context, turn, elapsed)
  }
  catch (error) {
    return seatFailure(error, seat, elapsed)
  }
}
