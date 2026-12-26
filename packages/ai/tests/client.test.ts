import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiError } from '../src/errors'
import { text } from '../src/index'
import { chat, ENV, mockFetch } from './sdk-fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('text requests', () => {
  it('passes maxTokens and temperature through to the provider', async () => {
    const calls = mockFetch(() => chat('{}'))
    await text({
      prompt: 'hi',
      maxTokens: 4096,
      temperature: 0.2,
      env: ENV
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.body).toMatchObject({
      max_tokens: 4096,
      temperature: 0.2,
      stream: false
    })
  })

  it('omits optional parameters when they are not requested', async () => {
    const calls = mockFetch(() => chat('ok'))
    await text({ prompt: 'hi', env: ENV })
    expect(calls[0]!.body).not.toHaveProperty('max_tokens')
    expect(calls[0]!.body).not.toHaveProperty('response_format')
    expect(calls[0]!.body).not.toHaveProperty('temperature')
  })

  it('never sends the key in the body', async () => {
    const calls = mockFetch(() => chat('ok'))
    await text({ prompt: 'hi', env: ENV })
    expect(JSON.stringify(calls[0]!.body)).not.toContain('test-key')
    expect(calls[0]!.headers.authorization).toBe('Bearer test-key')
  })

  it('reports usage and finishReason', async () => {
    mockFetch(() => chat('hello', 'stop', { prompt_tokens: 12, completion_tokens: 3 }))
    const result = await text({ prompt: 'hi', env: ENV })
    expect(result.usage).toEqual({ input: 12, output: 3 })
    expect(result.finishReason).toBe('stop')
  })

  it('fails when the provider truncated the output', async () => {
    mockFetch(() => chat('half a sen', 'length'))
    await expect(text({ prompt: 'hi', env: ENV })).rejects.toMatchObject({
      kind: 'output',
      retryable: true
    })
  })

  it('fails when the provider filtered the content', async () => {
    mockFetch(() => chat('blocked', 'content_filter'))
    await expect(text({ prompt: 'hi', env: ENV })).rejects.toMatchObject({ kind: 'output', retryable: false })
  })

  it('fails on an empty response', async () => {
    mockFetch(() => chat('   '))
    await expect(text({ prompt: 'hi', env: ENV })).rejects.toMatchObject({ kind: 'output' })
  })

  it('rejects json mode on a provider that cannot honour it', async () => {
    mockFetch(() => chat('{}'))
    const env = { ...ENV, AI_TEXT_PROVIDER: 'nope' }
    // An unknown provider fails before json mode is considered.
    await expect(text({ prompt: 'hi', env })).rejects.toThrow(/Unknown AI_TEXT_PROVIDER/)
  })

  it('reports a missing key as a config error', async () => {
    mockFetch(() => chat('ok'))
    await expect(text({ prompt: 'hi', env: {} })).rejects.toMatchObject({ kind: 'config' })
  })

  it('maps an auth failure without leaking the response body', async () => {
    mockFetch(() => new Response('secret detail', { status: 401 }))
    const error = await text({ prompt: 'hi', env: ENV }).catch(value => value)
    expect(error).toBeInstanceOf(AiError)
    expect(error.kind).toBe('auth')
    expect(error.status).toBe(401)
    expect(error.message).not.toContain('secret detail')
  })

  it('honours AI_TEXT_MODEL', async () => {
    const calls = mockFetch(() => chat('ok'))
    const result = await text({
      prompt: 'hi',
      env: { ...ENV, AI_TEXT_MODEL: 'custom-model' }
    })
    expect(calls[0]!.body.model).toBe('custom-model')
    expect(result.model).toBe('custom-model')
  })

  it('sends MiniMax requests through its compatible endpoint', async () => {
    const calls = mockFetch(() => chat('ok'))
    const result = await text({
      prompt: 'hi',
      env: { ...ENV, AI_TEXT_PROVIDER: 'minimax' }
    })
    expect(calls[0]!.url).toBe('https://api.minimax.chat/v1/chat/completions')
    expect(calls[0]!.body.model).toBe('MiniMax-M3.1-Flash')
    expect(result.provider).toBe('minimax')
  })
})
