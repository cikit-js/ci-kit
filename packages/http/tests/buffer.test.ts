import { afterEach, expect, it, vi } from 'vitest'
import { requestBuffer, WriteUnknownError } from '../src'

afterEach(() => vi.unstubAllGlobals())

it('distinguishes a lost write response from an interrupted download', async () => {
  const failure = new Error('connection interrupted')
  const send = vi.fn().mockResolvedValue({
    ok: true,
    arrayBuffer: async () => { throw failure }
  })
  vi.stubGlobal('fetch', send)
  const url = 'https://example.invalid'
  const error = await requestBuffer(url, { method: 'post' }).catch(error => error)
  expect(error).toBeInstanceOf(WriteUnknownError)
  expect(error).toMatchObject({ method: 'POST', cause: failure })
  await expect(requestBuffer(url)).rejects.toBe(failure)
  expect(send).toHaveBeenCalledTimes(2)
})

it('rejects unsupported timer values before sending a request', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  for (const options of [
    { timeoutMs: -1 },
    { timeoutMs: 0.5 },
    { timeoutMs: 2 ** 31 },
    { retryDelayMs: 2 ** 31 }
  ]) {
    await expect(requestBuffer('https://example.invalid', { method: 'POST' }, options)).rejects.toThrow(RangeError)
  }
  expect(send).not.toHaveBeenCalled()
})
