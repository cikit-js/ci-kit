import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { GitHubClient } from '../src'

const client = new GitHubClient({ owner: 'org', repo: 'test', token: 'test' })
const target = {
  tagName: 'v1',
  commit: 'a'.repeat(40)
}
const change = {
  ...target,
  section: {
    start: '[x]',
    end: '[/x]',
    content: 'new',
    append: true
  }
}
const tag = {
  object: { type: 'commit', sha: target.commit }
}
afterEach(() => vi.unstubAllGlobals())

it('does not create or patch when a successful lookup returns incomplete data', async () => {
  for (const payload of [
    null,
    { tag_name: 'v1', id: 1 },
    { tag_name: 'v1', body: '' }
  ]) {
    const send = vi.fn().mockResolvedValueOnce(Response.json(tag)).mockResolvedValueOnce(Response.json(payload))
    vi.stubGlobal('fetch', send)
    expect(await client.syncRelease(change)).toEqual({ status: 'unknown' })
    expect(send).toHaveBeenCalledTimes(2)
  }
})

it('resolves annotated tags, verifies a lost PATCH and skips identical content', async () => {
  let body = 'manual'
  const writes: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/git/ref/')) {
      return Response.json({
        object: { type: 'tag', sha: 'nested' }
      })
    }
    if (url.endsWith('/git/tags/nested'))
      return Response.json(tag)
    if (init.method === 'PATCH') {
      writes.push(url)
      body = JSON.parse(String(init.body)).body
      throw new DOMException('lost', 'TimeoutError')
    }
    return Response.json({ id: 1, tag_name: 'v1', body })
  })
  expect(await client.syncRelease(change, { readOnly: true })).toEqual({ status: 'unknown' })
  expect(await client.syncRelease(change)).toMatchObject({ status: 'confirmed', action: 'written' })
  expect(body).toBe('manual\n\n[x]\nnew\n[/x]')
  expect(await client.syncRelease(change)).toMatchObject({ status: 'confirmed', action: 'unchanged' })
  expect(writes).toHaveLength(1)
})

it('uploads one missing file and checks its digest without replacing mismatches', async () => {
  const filePath = import.meta.filename
  let digest = ''
  let uploads = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/git/ref/'))
      return Response.json(tag)
    if (init.method === 'POST') {
      uploads++
      digest = `sha256:${createHash('sha256').update(await readFile(filePath)).digest('hex')}`
      return Response.json({})
    }
    return Response.json({
      tag_name: 'v1',
      upload_url: 'https://example.invalid/assets',
      assets: digest
        ? [
            { name: 'x', digest, state: 'uploaded' }
          ]
        : []
    })
  })
  const sync = () => client.syncAsset(target, { filePath, name: 'x' })
  expect((await sync()).status).toBe('confirmed')
  expect((await sync()).status).toBe('confirmed')
  digest = 'other'
  expect((await sync()).status).toBe('conflict')
  expect(uploads).toBe(1)
})
