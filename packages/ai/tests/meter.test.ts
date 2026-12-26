import type { TextRequestEvent } from '../src'
import { afterEach, expect, it, vi } from 'vitest'
import { createRequestBudget, image, text } from '../src'
import { calls, mock, options, reply, tools } from './sdk-fixtures'

afterEach(() => vi.unstubAllGlobals())

it('charges nested budgets atomically and preserves the unused parent balance', () => {
  const root = createRequestBudget(3)
  const child = root.child(2)
  const leaf = child.child(1)
  expect(leaf.reserve()).toBe(true)
  expect(leaf.reserve()).toBe(false)
  expect(child.remaining).toBe(1)
  expect(child.reserve()).toBe(true)
  expect(child.reserve()).toBe(false)
  expect(root.remaining).toBe(1)
  expect(() => root.child(-1)).toThrow()
  const other = root.child(10)
  expect(root.reserve()).toBe(true)
  expect(other.reserve()).toBe(false)
  expect(other.remaining).toBe(0)
})

it('pairs each tool step with a unique HTTP request and omits private data', async () => {
  const requests = mock(calls(['read']), reply('secret'))
  const events: TextRequestEvent[] = []
  const result = await text({
    ...options,
    tools,
    executeTool: () => 'secret',
    onRequest(event) { events.push(event) }
  })
  expect(result.metrics?.requests).toBe(2)
  expect(requests).toHaveLength(2)
  expect(events.map(e => e.type)).toEqual([
    'started',
    'completed',
    'started',
    'completed'
  ])
  expect(events[0]?.id).toBe(events[1]?.id)
  expect(events[2]?.id).toBe(events[3]?.id)
  expect(events[0]?.id).not.toBe(events[2]?.id)
  expect(events[1]).toMatchObject({
    input: 21,
    output: 4,
    toolCalls: 1,
    durationMs: expect.any(Number),
    model: expect.any(String),
    finishReason: 'tool_calls'
  })
  expect(JSON.stringify(events)).not.toMatch(/secret|local-key|Check the port/)
})

it('does not resend an image generation request when its response is lost', async () => {
  const send = vi.fn().mockRejectedValue(new DOMException('lost', 'TimeoutError'))
  vi.stubGlobal('fetch', send)
  await expect(image({
    prompt: 'test',
    env: { AI_IMAGE_PROVIDER: 'seedream', AI_IMAGE_API_KEY: 'fake' }
  })).rejects.toMatchObject({ kind: 'network', retryable: false })
  expect(send).toHaveBeenCalledTimes(1)
})

it('checks multi-step tool support before making a paid call', async () => {
  const requests = mock(reply('unreachable'))
  await expect(text({
    ...options,
    env: { ...options.env, AI_TEXT_MODEL: 'unverified' },
    tools,
    executeTool: () => ''
  })).rejects.toMatchObject({ kind: 'config' })
  expect(requests).toHaveLength(0)
})

it('does not send a request when the preflight journal fails', async () => {
  const requests = mock(reply('unreachable'))
  await expect(text({
    ...options,
    async onRequest() { throw new Error('disk full') }
  })).rejects.toThrow()
  expect(requests).toHaveLength(0)
})
