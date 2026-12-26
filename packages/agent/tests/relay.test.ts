import type { AgentUsage } from '../src'
import { afterEach, expect, it, vi } from 'vitest'
import { relay } from '../src/relay'

afterEach(() => vi.unstubAllGlobals())

it('isolates the provider, checks the requested model and caps concurrent requests', async () => {
  const usage: AgentUsage = { unknown: true }
  const signal = AbortSignal.timeout(5000)
  const server = await relay({ apiKey: 'secret', model: 'M', baseUrl: 'https://example.invalid/v1' }, usage, 1, signal)
  const send = fetch
  const upstream = vi.fn(async () => new Response('data: done'))
  vi.stubGlobal('fetch', upstream)
  try {
    const post = (model: string) => send(`${server.url}/responses`, {
      method: 'POST',
      body: JSON.stringify({ model }),
      signal
    })
    expect((await post('other')).status).toBe(400)
    const results = await Promise.all([
      post('M'),
      post('M')
    ])
    expect(results.map(r => r.status).sort()).toEqual([200, 403])
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(upstream).toHaveBeenCalledWith('https://example.invalid/v1/responses', expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({ authorization: 'Bearer secret' })
    }))
    expect(server.exceeded()).toBe(true)
    expect(usage.requests).toBe(1)
  }
  finally {
    server.close()
  }
})
