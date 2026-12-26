import { afterEach, describe, expect, it, vi } from 'vitest'
import { text } from '../src/index'
import { chat, ENV, mockFetch } from './sdk-fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('text requests', () => {
  it('takes MiniMax schema replies from the reply tool and rejects plain text', async () => {
    const env = { ...ENV, AI_TEXT_PROVIDER: 'minimax' }
    const schema = {
      type: 'object' as const,
      properties: {
        speech: { type: 'string' as const },
        finished: { type: 'boolean' as const }
      },
      required: ['speech', 'finished']
    }
    const args = '{"speech":"hi","finished":false}'
    const calls = mockFetch(() => Response.json({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                function: { name: 'submit_reply', arguments: args }
              }
            ]
          }
        }
      ]
    }))
    await expect(text({ prompt: 'hi', env, schema })).resolves.toMatchObject({
      value: args,
      structured: { speech: 'hi', finished: false }
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.body.response_format).toBeUndefined()
    expect(calls[0]!.body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'submit_reply',
          description: expect.any(String),
          parameters: schema
        }
      }
    ])
    mockFetch(() => chat('plain reply'))
    await expect(text({ prompt: 'hi', env, schema })).rejects.toMatchObject({ kind: 'output', rawReply: 'plain reply' })
  })

  it('accepts natural text and allows an optional terminal tool with no speech', async () => {
    const terminalTool = {
      name: 'finish_speaking',
      parameters: { type: 'object' as const, properties: {} }
    }
    const options = { prompt: 'hi', env: ENV, terminalTool }
    const plain = mockFetch(() => chat('hello'))
    await expect(text(options)).resolves.toMatchObject({ value: 'hello' })
    expect(plain[0]!.body.tool_choice).toBe('auto')
    const ended = mockFetch(() => Response.json({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                function: { name: terminalTool.name, arguments: '{}' }
              }
            ]
          }
        }
      ]
    }))
    await expect(text(options)).resolves.toMatchObject({ value: '', structured: {} })
    expect(ended).toHaveLength(1)
  })

  it('executes provider tool calls and sends the result back before the final answer', async () => {
    let calls = 0
    const requests = mockFetch((_request) => {
      calls++
      if (calls === 1) {
        return Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call-1',
                    type: 'function',
                    function: { name: 'lookup', arguments: '{"term":"slow"}' }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        })
      }
      return chat('final answer')
    })
    const seen: unknown[] = []
    const result = await text({
      prompt: 'check this',
      tools: [
        {
          name: 'lookup',
          description: 'Look something up',
          parameters: {
            type: 'object',
            properties: {
              term: { type: 'string' }
            },
            required: ['term']
          }
        }
      ],
      executeTool: async (call) => {
        seen.push(call)
        return {
          matches: ['one']
        }
      },
      env: ENV
    })
    expect(result.value).toBe('final answer')
    expect(result.toolCalls).toEqual([
      {
        id: 'call-1',
        name: 'lookup',
        arguments: { term: 'slow' },
        result: {
          matches: ['one']
        },
        durationMs: expect.any(Number)
      }
    ])
    expect(seen).toEqual([
      {
        id: 'call-1',
        name: 'lookup',
        arguments: { term: 'slow' }
      }
    ])
    expect(requests[0]!.body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'lookup',
          description: 'Look something up',
          parameters: {
            type: 'object',
            properties: {
              term: { type: 'string' }
            },
            required: ['term']
          }
        }
      }
    ])
    expect(requests[1]!.body.messages).toEqual([
      { role: 'user', content: 'check this' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"term":"slow"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call-1', content: '{"matches":["one"]}' }
    ])
  })
})
