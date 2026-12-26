import type { TextOptions } from '../src'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequestBudget, text } from '../src'
import { calls, mock, options, reply, schema, toolResponse, tools } from './sdk-fixtures'

afterEach(() => vi.unstubAllGlobals())

describe('model tool loop', () => {
  it('returns a failed tool result to the model and keeps a local execution record', async () => {
    const requests = mock(calls(['read']), reply('unavailable'))
    const result = await text({
      ...options,
      tools,
      executeTool: () => BigInt(1)
    })
    expect(result.toolCalls?.[0]?.error).toBe('Tool result was not serializable')
    expect(JSON.stringify(requests[1]?.messages)).toContain('Tool result was not serializable')
  })

  it('stops on a truncated batch before the first callback', async () => {
    mock(toolResponse('length', ['read']))
    const executeTool = vi.fn()
    await expect(text({ ...options, tools, executeTool })).rejects.toMatchObject({ kind: 'output', retryable: true })
    expect(executeTool).not.toHaveBeenCalled()
  })

  it('retains completed step usage after a network timeout without replaying a tool', async () => {
    const executeTool = vi.fn(() => 'ok')
    const fetch = vi.fn().mockResolvedValueOnce(calls(['read'])).mockRejectedValueOnce(new DOMException('expired', 'TimeoutError'))
    vi.stubGlobal('fetch', fetch)
    await expect(text({ ...options, tools, executeTool })).rejects.toMatchObject({
      kind: 'network',
      metrics: { usageComplete: false, requests: 2 },
      usage: { input: 21, output: 4 }
    })
    expect(executeTool).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('runs tools sequentially, clips only the model context and accepts a single final call', async () => {
    const requests = mock(calls(['read'], ['read']), calls(['submit_reply']))
    const order: string[] = []
    const result = await text({
      ...options,
      schema,
      tools,
      maxToolCalls: 2,
      maxToolResultChars: 100,
      async executeTool(call) {
        order.push(call.id)
        await Promise.resolve()
        order.push('done')
        return 'x'.repeat(200)
      }
    })
    expect(order).toEqual(['call-0', 'done', 'call-1', 'done'])
    expect(requests[0]?.tool_choice).toBe('auto')
    expect(JSON.stringify(requests[1]?.messages)).toContain('[tool result truncated]')
    expect(result.toolCalls?.[0]?.result).toBe('x'.repeat(200))
    expect(result.structured).toEqual({ port: 4517 })
    expect(result.metrics).toMatchObject({ requests: 2, steps: 2, toolCalls: 3 })
    expect(result.usage).toEqual({ input: 42, output: 8 })
  })

  it('prevents mixed, unknown, malformed and over-budget batches from executing', async () => {
    const requests = mock(
      calls(['read'], ['submit_reply']),
      calls(['read'], ['unknown']),
      calls(['read'], ['read', '{"port":null}']),
      calls(['read'], ['read']),
      calls(['read'])
    )
    const executeTool = vi.fn()
    const limits: Partial<TextOptions>[] = [
      {},
      {},
      {},
      { maxToolCalls: 1 },
      { maxSteps: 1 }
    ]
    for (const limit of limits) {
      await expect(text({
        ...options,
        schema,
        tools,
        executeTool,
        ...limit
      })).rejects.toMatchObject({ kind: 'output' })
    }
    expect(executeTool).not.toHaveBeenCalled()
    expect(requests).toHaveLength(5)
  })

  it('keeps previous reads when a seat closes and never requests a third turn', async () => {
    const requests = mock(calls(['read']), calls(['finish_speaking', '{}']))
    const result = await text({
      ...options,
      tools,
      executeTool: () => 'source',
      terminalTool: {
        name: 'finish_speaking',
        parameters: { type: 'object', properties: {} }
      }
    })
    expect(requests).toHaveLength(2)
    expect(result.structured).toEqual({})
    expect(result.toolCalls).toHaveLength(1)
  })

  it('preserves known usage while marking a missing step as incomplete', async () => {
    mock(calls(['read']), reply('done', null))
    const result = await text({
      ...options,
      tools,
      executeTool: () => 1
    })
    expect(result.usage).toEqual({ input: 21, output: 4 })
    expect(result.metrics?.usageComplete).toBe(false)
  })

  it('shares the last request across callers without overdrawing it', async () => {
    const requests = mock(reply('ok'))
    const budget = createRequestBudget(1)
    const results = await Promise.allSettled([
      text({ ...options, budget }),
      text({ ...options, budget })
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')?.reason).toMatchObject({ kind: 'budget' })
    expect(budget.remaining).toBe(0)
    expect(requests).toHaveLength(1)
  })

  it('charges retries to the same budget without counting the same attempt twice', async () => {
    const requests = mock(new Response('busy', {
      status: 503,
      headers: { 'retry-after-ms': '1' }
    }), reply('ok'))
    const budget = createRequestBudget(2)
    const result = await text({ ...options, retries: 1, budget })
    expect(budget.remaining).toBe(0)
    expect(requests).toHaveLength(2)
    expect(result.metrics).toMatchObject({ requests: 2, steps: 1, usageComplete: false })
    expect(result.usage).toEqual({ input: 21, output: 4 })
  })
})
