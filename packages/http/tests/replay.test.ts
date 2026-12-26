import { afterEach, expect, it, vi } from 'vitest'
import { HttpError, request, requestJson, WriteUnknownError } from '../src'

afterEach(() => vi.unstubAllGlobals())

it.each(['GET', 'HEAD', 'OPTIONS'])('retries %s without retrying a caller cancellation', async (method) => {
  const send = vi.fn().mockRejectedValueOnce(new DOMException('slow', 'TimeoutError')).mockResolvedValue(new Response())
  vi.stubGlobal('fetch', send)
  await request('https://example.invalid', { method }, { retryDelayMs: 1 })
  expect(send).toHaveBeenCalledTimes(2)
  const signal = AbortSignal.abort()
  await expect(request('https://example.invalid', { method, signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(send).toHaveBeenCalledTimes(2)
})

it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('does not replay %s on loss or invalid JSON', async (method) => {
  const send = vi.fn().mockRejectedValueOnce(new DOMException('slow', 'TimeoutError')).mockResolvedValueOnce(new Response('broken')).mockResolvedValueOnce(new Response('', { status: 503 }))
  vi.stubGlobal('fetch', send)
  for (const kind of [WriteUnknownError, WriteUnknownError, HttpError])
    await expect(requestJson('https://example.invalid', { method })).rejects.toBeInstanceOf(kind)
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[0]?.[1].redirect).toBe('error')
})

it('respects explicit replay limits', async () => {
  const send = vi.fn().mockRejectedValue(new Error('ECONNRESET'))
  vi.stubGlobal('fetch', send)
  await expect(request('https://example.invalid', { method: 'POST' }, { retries: 1, retryDelayMs: 1 })).rejects.toBeInstanceOf(WriteUnknownError)
  await expect(request('https://example.invalid', {}, { retries: 0 })).rejects.toThrow('ECONNRESET')
  await expect(request('https://example.invalid', {}, { retries: -1 })).rejects.toThrow(RangeError)
  expect(send).toHaveBeenCalledTimes(3)
})
