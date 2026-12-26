import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { createRequestBudget, resolveTextProvider, text } from '../src'
import { typedText } from '../src/zod'
import { answer, calls, env, mock, options, reply, schema, tools, usage } from './sdk-fixtures'

afterEach(() => vi.unstubAllGlobals())

describe('model output contracts', () => {
  it('uses named submission only on a verified model and preserves raw JSON', async () => {
    const args = '{ "port": 4517 }'
    const requests = mock(calls(['submit_reply', args]), calls(['submit_reply']))
    const result = await text({ ...options, schema, reasoningEffort: 'low' })
    expect(result).toMatchObject({
      structured: { port: 4517 },
      value: args,
      finishReason: 'tool_calls'
    })
    expect(requests[0]).toMatchObject({
      url: 'https://api.minimax.cn/v1/chat/completions',
      model: 'MiniMax-M4',
      reasoning_effort: 'low',
      tool_choice: {
        type: 'function',
        function: { name: 'submit_reply' }
      },
      messages: [
        { role: 'user', content: options.prompt }
      ]
    })
    await text({
      ...options,
      schema,
      env: { ...env, AI_TEXT_MODEL: 'other' }
    })
    expect(requests[1]?.tool_choice).toBe('auto')
  })

  it('rejects plain JSON, extra fields and a repeated submission with usage intact', async () => {
    const requests = mock(reply(answer), calls(['submit_reply', '{"port":1,"x":2}']), calls(['submit_reply'], ['submit_reply']))
    for (let i = 0; i < 3; i++) {
      await expect(text({ ...options, schema })).rejects.toMatchObject({
        kind: 'output',
        usage: { input: 21, output: 4 },
        metrics: { requests: 1, usageComplete: true }
      })
    }
    expect(requests).toHaveLength(3)
  })

  it('enables native output only for a verified model and validates locally', async () => {
    const requests = mock(reply(answer), reply('{"port":"4517"}'), reply('markdown'))
    const base = { ...options, schema, schemaMode: 'native' } as const
    await expect(text(base)).rejects.toMatchObject({ kind: 'config' })
    expect(requests).toHaveLength(0)
    const provider = {
      ...resolveTextProvider(env),
      id: 'local',
      structuredOutputModels: ['MiniMax-M4']
    }
    await expect(text({ ...base, provider })).resolves.toMatchObject({
      structured: { port: 4517 }
    })
    expect(requests[0]?.response_format).toMatchObject({ type: 'json_schema' })
    for (let i = 0; i < 2; i++) {
      await expect(text({ ...base, provider })).rejects.toMatchObject({
        kind: 'output',
        usage: { input: 21, output: 4 }
      })
    }
    expect(resolveTextProvider(env).structuredOutputModels).toBeUndefined()
  })

  it('checks Zod refinements and aggregates an explicit single repair', async () => {
    const requests = mock(calls(['submit_reply', '{"port":0}']), calls(['submit_reply']))
    const result = await typedText({
      ...options,
      schema: z.strictObject({
        port: z.number().int().positive()
      }),
      repair: true
    })
    expect(result.structured.port).toBe(4517)
    expect(result.usage).toEqual({ input: 42, output: 8 })
    expect(result.metrics?.requests).toBe(2)
    expect(JSON.stringify(requests[1]?.messages)).toContain('too_small')
  })

  it('keeps the rejected answer usage if a repair exhausts the budget', async () => {
    const requests = mock(calls(['submit_reply', '{"port":0}']))
    await expect(typedText({
      ...options,
      schema: z.object({
        port: z.number().positive()
      }),
      repair: true,
      budget: createRequestBudget(1)
    })).rejects.toMatchObject({
      kind: 'budget',
      usage: { input: 21, output: 4 }
    })
    expect(requests).toHaveLength(1)
  })

  it('never accepts plain JSON or repairs more than once', async () => {
    const requests = mock(reply(answer), calls(['submit_reply', '{"port":"4517"}']))
    await expect(typedText({
      ...options,
      schema: z.object({
        port: z.number().int()
      }),
      repair: true
    })).rejects.toMatchObject({
      kind: 'output',
      metrics: { requests: 2 },
      usage: { input: 42, output: 8 }
    })
    expect(requests).toHaveLength(2)
  })

  it('accounts for a malformed success envelope without exposing provider data', async () => {
    mock(Response.json({ choices: [], usage, detail: 'sensitive' }))
    const error = await text(options).catch(e => e)
    expect(error).toMatchObject({
      kind: 'output',
      usage: { input: 21, output: 4 }
    })
    expect(error.describe()).not.toContain('sensitive')
  })

  it('rejects repair with external tools before any request', async () => {
    const requests = mock()
    await expect(typedText({
      ...options,
      schema: z.object({}),
      repair: true,
      tools,
      executeTool: vi.fn()
    })).rejects.toMatchObject({ kind: 'config' })
    expect(requests).toHaveLength(0)
  })
})
