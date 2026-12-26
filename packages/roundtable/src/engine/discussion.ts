import type { Statement } from '../prompt'
import type { Seat } from '../seat'
import type { DiscussionResult, EngineOptions, Usage } from './discussion-types'
import { setTimeout as wait } from 'node:timers/promises'
import { spoken } from '../summary'
import { describeError, isAbortError } from './call'
import { runSeatLoop } from './discussion-seat'
import { emptyStatement, outputFrom } from './discussion-statements'

export { emptyStatement, outputFrom } from './discussion-statements'
export * from './discussion-types'

export async function discuss(options: EngineOptions): Promise<DiscussionResult> {
  const { loaded, signal } = options
  signal?.throwIfAborted()
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? ((ms: number) => wait(ms, undefined, { signal }))
  const seats = loaded.seats.filter(seat => seat.enabled)
  const startedAt = options.startedAt ?? now()
  const deadline = startedAt + loaded.table.durationMs
  const effort = loaded.table.reasoningEffort
  const pool: Statement[] = [
    ...(options.priorPool ?? [])
  ]
  // Replay once on resume. A missing request count in an old record stays unknown.
  const counts = new Map<string, { statementCount: number, requestCount?: number }>()
  function count(line: Statement) {
    const total = counts.get(line.seat) ?? { statementCount: 0, requestCount: 0 }
    if (spoken(line))
      total.statementCount++
    total.requestCount = total.requestCount === undefined || line.requests === undefined
      ? undefined
      : total.requestCount + line.requests
    counts.set(line.seat, total)
  }
  pool.forEach(count)
  const usage: Usage = { input: 0, output: 0 }
  let abortedBy: DiscussionResult['abortedBy']
  let stopped = false
  const gate = new Map<string, number>()
  const quiet = new Set<string>()
  const waiting = new Set<string>()
  const gone = new Set<string>()
  const lastChanceUsed = new Set<string>()
  const unfinished = new Set<string>()
  const stalled = (): boolean => {
    const live = seats.filter(seat => !gone.has(seat.id) && !quiet.has(seat.id))
    return live.length > 0 && live.every(seat => waiting.has(seat.id))
  }
  const freshStatements = (): Statement[] => pool.slice(options.priorPool?.length ?? 0)
  const land = (statement: Statement): Promise<void> | void => {
    statement.id = `${options.attempt ?? 1}-${pool.length + 1}`
    pool.push(statement)
    options.checkpoint?.(statement, abortedBy)
    count(statement)
    const notify = () => options.events?.onStatement?.(statement)
    return options.persist
      ? Promise.resolve(options.persist()).then(notify)
      : notify()
  }
  const mentions = (text: string, seat: Seat): boolean => text.includes(seat.identity.name) || text.includes(seat.id)
  const wakeMentioned = (statement: Statement): void => {
    if (statement.status !== 'completed')
      return
    for (const id of quiet) {
      const seat = seats.find(item => item.id === id)
      if (seat && mentions(statement.content, seat)) {
        quiet.delete(id)
        gate.delete(id)
      }
    }
  }
  const state = {
    loaded,
    options,
    pool,
    counts,
    usage,
    now,
    sleep,
    deadline,
    effort,
    gate,
    quiet,
    waiting,
    gone,
    lastChanceUsed,
    unfinished,
    stalled,
    land,
    wakeMentioned,
    isStopped: () => stopped,
    stop: (seat: string, error: string) => {
      if (!abortedBy || error === 'budget-exhausted')
        abortedBy = { seat, error }
      stopped = true
    }
  }
  const started = new Set<string>()
  function start(seat: Seat) {
    if (!started.has(seat.id)) {
      started.add(seat.id)
      options.events?.onSeat?.({ type: 'seat.started', seatId: seat.id })
    }
  }
  const opener = loaded.table.discussion?.opening
  if (opener && !pool.length) {
    const seat = loaded.byId.get(opener.seat)!
    start(seat)
    await runSeatLoop(seat, state, true)
  }
  const active = seats.filter((seat) => {
    const previous = pool.findLast(line => line.seat === seat.id)
    if (previous?.lastChanceUsed)
      lastChanceUsed.add(seat.id)
    if (previous?.waitForPeer && previous === pool.at(-1)) {
      gate.set(seat.id, pool.length)
      unfinished.add(seat.id)
    }
    if (previous?.finished || previous?.status === 'failed') {
      gone.add(seat.id)
      return false
    }
    return true
  })
  if (stopped)
    active.length = 0
  for (const seat of active)
    start(seat)
  await Promise.all(active.map(async seat => runSeatLoop(seat, state).catch(async (error) => {
    signal?.throwIfAborted()
    if (isAbortError(error))
      throw error
    const message = describeError(error).text
    if (seat.seat.fallback === 'abort')
      state.stop(seat.id, message)
    await land(emptyStatement(seat, 'failed', { error: message }))
  })))
  const reason = abortedBy
    ? abortedBy.error === 'budget-exhausted'
      ? 'budget-exhausted'
      : 'seat-failed'
    : now() >= deadline
      ? 'deadline'
      : seats.every(seat => pool.findLast(s => s.seat === seat.id)?.finished)
        ? 'finished'
        : 'idle'
  for (const seatId of started) {
    const line = pool.findLast(s => s.seat === seatId)
    options.events?.onSeat?.({
      type: 'seat.finished',
      seatId,
      reason: line?.endReason ?? (line?.finished
        ? 'finished'
        : line?.status === 'failed'
          ? 'failed'
          : reason)
    })
  }
  return {
    reason,
    statements: freshStatements(),
    abortedBy,
    usage,
    output: outputFrom(freshStatements(), loaded.table.outputFields, loaded.table.outputStrategy)
  }
}
