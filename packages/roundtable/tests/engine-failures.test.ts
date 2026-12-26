import { describe, expect, it } from 'vitest'
import { discuss } from '../src/engine'
import { A, B, loaded, seat } from './engine-fixtures'
import { aiError, fakeClock, stubText } from './helpers'

describe('discuss', () => {
  it('gives a seat that fails with skip a failed statement and lets others talk on', async () => {
    const clock = fakeClock()
    const { callText } = stubText({
      reply: (call) => {
        clock.advance(500)
        return call.system?.includes('甲。')
          ? new Error('boom')
          : '正常发言'
      }
    })
    const result = await discuss({
      loaded: loaded([A, B]),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    const failed = result.statements.filter(item => item.seat === 'a')
    expect(failed).toHaveLength(1)
    expect(failed[0]!.status).toBe('failed')
    expect(failed[0]!.error).toBe('boom')
    // A seat that fails leaves the room; it does not vote and does not come back.
    expect(result.abortedBy).toBeUndefined()
    // The other seat still spoke: one failure does not cancel the meeting.
    expect(result.statements.filter(item => item.seat === 'b').length).toBeGreaterThanOrEqual(1)
  })

  it('retries a retryable failure for a seat with fallback: retry', async () => {
    const retrying = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
  fallback: retry
---
甲。
`)
    const clock = fakeClock()
    let attempts = 0
    const error = await aiError('server', true)
    const { callText, calls } = stubText({
      reply: () => {
        clock.advance(500)
        attempts++
        // Fail once, then a real statement, then keep talking.
        return attempts === 1
          ? error
          : '补上了'
      }
    })
    await discuss({
      loaded: loaded([retrying], { durationMs: 1_000 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(calls.map(call => call.retries)).toEqual([0, 0])
    expect(calls.every(call => call.system?.includes('甲。'))).toBe(true)
    expect(attempts).toBe(2)
  })

  it('does not retry a failure that cannot succeed later', async () => {
    const retrying = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
  fallback: retry
---
甲。
`)
    const clock = fakeClock()
    const error = await aiError('auth', false)
    const { callText, calls } = stubText({
      reply: () => {
        clock.advance(500)
        return error
      }
    })
    const result = await discuss({
      loaded: loaded([retrying]),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(calls).toHaveLength(1)
    expect(result.statements[0]!.status).toBe('failed')
  })

  it('ends the whole meeting for a seat with fallback: abort', async () => {
    const aborting = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
  fallback: abort
---
甲。
`)
    const clock = fakeClock()
    const { callText } = stubText({
      reply: (call) => {
        clock.advance(500)
        return call.system?.includes('甲。')
          ? new Error('凭证失效')
          : '正常'
      }
    })
    const result = await discuss({
      loaded: loaded([aborting, B]),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(result.abortedBy?.seat).toBe('a')
    expect(result.abortedBy?.error).toBe('凭证失效')
  })

  it('never asks a non-retry seat to be retried by the transport', async () => {
    const clock = fakeClock()
    const { callText, calls } = stubText({
      reply: () => {
        clock.advance(2_000)
        return '一句'
      }
    })
    await discuss({
      loaded: loaded([A], { durationMs: 2_500 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(calls[0]!.retries).toBe(0)
  })
})
