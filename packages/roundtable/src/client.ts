import type { SeatCaller } from './engine'
import type { Statement } from './prompt'
import type { PendingTurn } from './record'
import type { RunnerContext } from './runner-loop'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { resolveTextProvider, text } from '@ci-kit/ai'

/** Save a turn even for older injected callers which do not expose transport events. */
export function meetingClient({ options, state, persist }: RunnerContext): SeatCaller {
  const ai = options.ai
  const call = options.callText ?? text
  const provider = typeof ai?.provider === 'string'
    ? resolveTextProvider({ AI_TEXT_PROVIDER: ai.provider })
    : ai?.provider
  const env = options.env ?? process.env
  return async (request, turn) => {
    const pending: PendingTurn = {
      id: randomUUID(),
      seatId: turn.seatId,
      requests: []
    }
    state.pending ??= []
    state.pending.push(pending)
    await persist()
    request.signal?.throwIfAborted()
    const model = ai?.model ?? provider?.model
    return call({
      ...request,
      ...(provider && { provider }),
      ...(model && {
        env: { ...env, AI_TEXT_MODEL: model }
      }),
      budget: ai?.budget,
      // With the legacy retry policy the seat loop owns the one extra attempt.
      retries: ai?.retries ?? 0,
      timeoutMs: Math.min(ai?.timeoutMs ?? 60000, Math.max(1, turn.remainingMs)),
      async onRequest(event) {
        if (!state.pending?.includes(pending))
          return
        const index = pending.requests.findIndex(entry => entry.id === event.id)
        if (index < 0)
          pending.requests.push(event)
        else
          pending.requests[index] = event
        await persist()
      }
    }, turn)
  }
}

export function settleTurn(context: RunnerContext, statement: Statement) {
  const { state, options } = context
  const requests = state.pending?.filter(turn => turn.seatId === statement.seat).flatMap(turn => turn.requests) ?? []
  state.pending = state.pending?.filter(turn => turn.seatId !== statement.seat)
  if (requests.length && statement.requests === undefined) {
    statement.requests = requests.length
    statement.usageComplete = false
  }
  if (requests.length && !statement.usage) {
    for (const event of requests) {
      if (event.type === 'completed' && (event.input !== undefined || event.output !== undefined)) {
        statement.usage ??= { input: 0, output: 0 }
        statement.usage.input += event.input ?? 0
        statement.usage.output += event.output ?? 0
      }
    }
  }
  state.usage.input += statement.usage?.input ?? 0
  state.usage.output += statement.usage?.output ?? 0
  options.onUsage?.({
    requests: statement.requests,
    input: statement.usage?.input,
    output: statement.usage?.output,
    unknown: statement.usageComplete !== true || statement.requests === undefined
  })
}
