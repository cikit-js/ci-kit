import { afterEach, expect, it, vi } from 'vitest'
import { GitlabClient } from '../src'

const client = new GitlabClient({ baseUrl: 'https://example.invalid', projectId: 1, token: 'test' })
const target = {
  tagName: 'v1',
  commit: 'a'.repeat(40)
}
afterEach(() => vi.unstubAllGlobals())

it('does not translate a permission failure to a missing release', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }))
  await expect(client.getRelease('v1')).rejects.toMatchObject({ status: 403 })
})

it('refuses to create a release after a malformed successful lookup', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({
    commit: { id: target.commit }
  })).mockResolvedValueOnce(Response.json(null))
  vi.stubGlobal('fetch', send)
  expect(await client.syncRelease({
    ...target,
    body: 'new',
    owns: () => true
  })).toEqual({ status: 'unknown' })
  expect(send).toHaveBeenCalledTimes(2)
})

it('fails on incomplete pagination without replaying the current page', async () => {
  for (const next of ['1', 'NaN', '3']) {
    const send = vi.fn().mockResolvedValueOnce(Response.json([], {
      headers: { 'x-next-page': next }
    }))
    vi.stubGlobal('fetch', send)
    await expect(client.listPackages()).rejects.toThrow('Invalid GitLab next page')
    expect(send).toHaveBeenCalledTimes(1)
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json('invalid')))
  await expect(client.listPackages()).rejects.toThrow('Invalid GitLab page')
})

it('creates once and checks ownership before updating', async () => {
  let release: Record<string, unknown> | undefined
  const writes: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('repository/tags')) {
      return Response.json({
        commit: { id: target.commit }
      })
    }
    if (init.method) {
      writes.push(init.method)
      release = {
        ...release,
        ...JSON.parse(String(init.body))
      }
    }
    return release
      ? Response.json(release)
      : new Response(null, { status: 404 })
  })
  const sync = (body: string) => client.syncRelease({
    ...target,
    body,
    owns: s => s.startsWith('mine')
  })
  expect((await sync('mine 1')).status).toBe('confirmed')
  expect((await sync('mine 2')).status).toBe('confirmed')
  expect((await sync('mine 2')).status).toBe('confirmed')
  release!.description = 'manual'
  expect((await sync('mine 3')).status).toBe('conflict')
  expect(writes).toEqual(['POST', 'PUT'])
})

it('repairs a link only when the previous URL matches', async () => {
  const link = { id: 7, name: 'archive', url: 'https://example.invalid/old' }
  const wanted = { name: link.name, url: 'https://example.invalid/new' }
  const writes: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('repository/tags')) {
      return Response.json({
        commit: { id: target.commit }
      })
    }
    if (init.method) {
      writes.push(url)
      Object.assign(link, JSON.parse(String(init.body)))
    }
    return Response.json([link])
  })
  expect((await client.syncLink(target, wanted)).status).toBe('conflict')
  expect((await client.syncLink(target, wanted, { previousUrl: link.url })).status).toBe('confirmed')
  expect((await client.syncLink(target, wanted)).status).toBe('confirmed')
  expect(writes).toHaveLength(1)
  expect(writes[0]).toContain('/assets/links/7')
})
