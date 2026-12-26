import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { reviewRelease } from '../../../scripts/release-flow'
import { GitHubClient } from '../src'

it('resumes from a missing release response without replaying the meeting or the write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-flow-'))
  const client = new GitHubClient({ owner: 'org', repo: 'test', token: 'fake' })
  const commit = 'a'.repeat(40)
  const tagCommit = vi.spyOn(client, 'tagCommit').mockResolvedValue(commit)
  const sync = vi.spyOn(client, 'syncRelease').mockResolvedValueOnce({ status: 'unknown' }).mockResolvedValue({
    status: 'confirmed',
    action: 'unchanged',
    value: {
      tag_name: 'v1',
      body: '',
      id: 1,
      html_url: 'https://example.invalid/v1',
      name: 'v1',
      draft: false,
      prerelease: false,
      assets: [],
      upload_url: ''
    }
  })
  const callText = vi.fn(async () => ({ value: 'ok', model: 'test', provider: 'test' }))
  const run = () => reviewRelease({
    root,
    client,
    commit,
    tagName: 'v1',
    repository: 'org/test',
    attemptGroup: '7',
    previousTag: null,
    commits: 1,
    files: 2,
    meeting: {
      configDir: resolve('.ci-kit/roundtable/release-review'),
      context: 'test',
      callText
    }
  })
  try {
    await expect(run()).rejects.toMatchObject({ code: 'write-unknown' })
    expect(callText).toHaveBeenCalledTimes(15)
    const result = await run()
    expect(result.url).toBe('https://example.invalid/v1')
    expect(sync.mock.calls[1]?.[1]).toEqual({ readOnly: true })
    await run()
    expect(sync).toHaveBeenCalledTimes(2)
    expect(callText).toHaveBeenCalledTimes(15)
    tagCommit.mockResolvedValue('b'.repeat(40))
    await expect(run()).rejects.toThrow()
    expect(sync).toHaveBeenCalledTimes(2)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
