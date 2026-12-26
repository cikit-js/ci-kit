import { inspect } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { createRequestBudget, image, text } from '../src'
import { options } from './sdk-fixtures'

const env = { AI_IMAGE_API_KEY: 'fixture', AI_IMAGE_MODEL: 'override' }
const input = { env, prompt: 'test', retries: 0 }

afterEach(() => vi.unstubAllGlobals())

it('rejects invalid generation options without consuming budget or making requests', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const budget = createRequestBudget(1)
  for (const config of [
    { maxTokens: 0 },
    { maxTokens: 1.5 },
    { temperature: Number.NaN }
  ]) {
    await expect(text({
      ...options,
      ...config,
      budget
    })).rejects.toMatchObject({ kind: 'config' })
  }
  expect(budget.remaining).toBe(1)
  for (const size of [
    '-5x8',
    '10x0',
    '1.5x2',
    '1x2x3',
    '1e3x20',
    '9007199254740992x8'
  ])
    await expect(image({ ...input, size })).rejects.toMatchObject({ kind: 'config' })
  for (const config of [
    { retries: -1 },
    { timeoutMs: 2 ** 31 },
    {
      env: { ...env, AI_IMAGE_PROVIDER: 'constructor' }
    }
  ]) {
    await expect(image({
      ...input,
      ...config
    })).rejects.toMatchObject({ kind: 'config' })
  }
  expect(send).not.toHaveBeenCalled()
})

it('reports malformed image envelopes as output errors with the selected model', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const replies = [
    null,
    {
      data: [null]
    },
    {
      data: [
        { b64_json: {} }
      ]
    },
    {
      data: [
        { url: 'https://' }
      ]
    },
    {
      data: [
        {
          error: { code: 'bad code with secret', message: 'secret' }
        }
      ]
    }
  ]
  for (const reply of replies) {
    send.mockResolvedValueOnce(Response.json(reply))
    const error = await image(input).catch(error => error)
    expect(error).toMatchObject({ kind: 'output', model: 'override' })
    expect(error.describe()).not.toContain('secret')
  }
  expect(send).toHaveBeenCalledTimes(replies.length)
})

it('keeps download credentials and provider payloads out of CI errors', async () => {
  const url = 'https://example.invalid/img?signature=secret'
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  for (const kind of ['auth', 'network']) {
    send.mockResolvedValueOnce(Response.json({
      data: [
        { url }
      ]
    }))
    if (kind === 'auth')
      send.mockResolvedValueOnce(new Response('secret', { status: 403 }))
    else
      send.mockRejectedValueOnce(new Error(`failed to fetch ${url}`))
    const error = await image(input).catch(error => error)
    expect(error).toMatchObject({ kind })
    expect(error.describe()).not.toContain('secret')
    expect(inspect(error)).not.toContain('secret')
  }
  expect(send).toHaveBeenCalledTimes(4)
})
