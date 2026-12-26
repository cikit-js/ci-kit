import type { SeatCallContext } from '../src/engine'
import { expect, it, vi } from 'vitest'
import { discuss, emptyStatement } from '../src/engine'
import { A, B, loaded, seat } from './engine-fixtures'
import { aiError } from './helpers'

const retrying = seat('---\nid: a\nrole: A\nseat:\n  fallback: retry\n---')
const done = {
  provider: 'test',
  model: 'test',
  value: 'done',
  structured: {}
}

it('starts no calls when cancelled before discussion', async () => {
  const callText = vi.fn()
  await expect(discuss({
    loaded: loaded([A]),
    context: [],
    callText,
    signal: AbortSignal.abort()
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(callText).not.toHaveBeenCalled()
})

it.each([false, true])('propagates cancellation during a turn with opening=%s', async (opening) => {
  const controller = new AbortController()
  const room = loaded([retrying])
  if (opening) {
    room.table.discussion = {
      opening: { seat: 'a', fallback: 'continue', timeoutMs: 500 }
    }
  }
  const signals: (AbortSignal | undefined)[] = []
  const checkpoint = vi.fn()
  await expect(discuss({
    loaded: room,
    context: [],
    signal: controller.signal,
    checkpoint,
    async callText(request) {
      signals.push(request.signal)
      controller.abort()
      request.signal?.throwIfAborted()
      return done
    }
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(signals).toHaveLength(1)
  expect(signals[0]?.aborted).toBe(true)
  expect(checkpoint).not.toHaveBeenCalled()
})

it('does not repeat the call if cancelled during retry backoff', async () => {
  const controller = new AbortController()
  const callText = vi.fn().mockRejectedValue(await aiError('server', true))
  await expect(discuss({
    loaded: loaded([retrying]),
    context: [],
    signal: controller.signal,
    callText,
    sleep: async () => controller.abort()
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(callText).toHaveBeenCalledTimes(1)
})

it.each([0, 2])('delegates explicit retries=%i without repeating the turn', async (transportRetries) => {
  const callText = vi.fn().mockRejectedValue(await aiError('server', true))
  await discuss({
    loaded: loaded([retrying]),
    context: [],
    transportRetries,
    callText
  })
  expect(callText).toHaveBeenCalledTimes(1)
  expect(callText.mock.calls[0]?.[0].retries).toBe(transportRetries)
})

it('resumes counts per seat and preserves unknown request totals across new turns', async () => {
  const seen: SeatCallContext[] = []
  const room = loaded([A, B])
  room.table.discussion = {
    speaking: { minStatements: 2 }
  }
  await discuss({
    loaded: room,
    context: [],
    priorPool: [
      emptyStatement(A, 'completed', { content: 'earlier', requests: 2 }),
      emptyStatement(A, 'completed', { content: '', requests: 1 }),
      emptyStatement(B, 'completed', { content: 'legacy' })
    ],
    checkpoint(line) { line.requests = 1 },
    async callText(_, turn) {
      seen.push(turn)
      return done
    }
  })
  const counts = (id: string) => seen.filter(t => t.seatId === id).map(t => [t.statementCount, t.requestCount])
  expect(counts('a')).toEqual([
    [1, 3],
    [2, 4]
  ])
  expect(counts('b')).toEqual([
    [1, undefined],
    [2, undefined]
  ])
})
