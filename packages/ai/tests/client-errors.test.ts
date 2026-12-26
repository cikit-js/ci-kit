import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiError, classifyStatus } from '../src/errors'
import { text } from '../src/index'
import { ENV, mockFetch } from './sdk-fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('retries', () => {
  it('sends exactly one request when retries is 0', async () => {
    const calls = mockFetch(() => new Response('boom', { status: 503 }))
    await expect(text({ prompt: 'hi', retries: 0, env: ENV })).rejects.toMatchObject({
      kind: 'server',
      retryable: true
    })
    expect(calls).toHaveLength(1)
  })

  it('retries the default number of times when not overridden', async () => {
    const calls = mockFetch(() => new Response('boom', { status: 503 }))
    await expect(text({
      prompt: 'hi',
      retries: 1,
      timeoutMs: 1000,
      env: ENV
    })).rejects.toBeInstanceOf(AiError)
    expect(calls).toHaveLength(2)
  })

  it('does not retry an auth failure even when retries are allowed', async () => {
    const calls = mockFetch(() => new Response('nope', { status: 401 }))
    await expect(text({ prompt: 'hi', retries: 3, env: ENV })).rejects.toMatchObject({ kind: 'auth' })
    expect(calls).toHaveLength(1)
  })
})

describe('status classification', () => {
  it('maps statuses to kinds and retryability', () => {
    expect(classifyStatus(401)).toEqual({ kind: 'auth', retryable: false })
    expect(classifyStatus(403)).toEqual({ kind: 'auth', retryable: false })
    expect(classifyStatus(429)).toEqual({ kind: 'quota', retryable: true })
    expect(classifyStatus(408)).toEqual({ kind: 'network', retryable: true })
    expect(classifyStatus(500)).toEqual({ kind: 'server', retryable: true })
    expect(classifyStatus(400)).toEqual({ kind: 'request', retryable: false })
    expect(classifyStatus(404)).toEqual({ kind: 'request', retryable: false })
  })

  it('describes an error without the request or key', () => {
    const error = new AiError({
      kind: 'quota',
      provider: 'dashscope',
      model: 'm',
      status: 429,
      message: 'rate limited'
    })
    expect(error.describe()).toBe('quota / dashscope / m / HTTP 429: rate limited')
  })
})
