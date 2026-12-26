import type { ReleaseChange, ReleaseTarget } from '@ci-kit/release'
import type { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { HttpError, requestJson } from '@ci-kit/http'
import { matchesCommit, syncRelease, syncResource } from '@ci-kit/release'

const API_VERSION = '2022-11-28'

export interface GitHubClientOptions {
  owner: string
  repo: string
  token: string
  apiBaseUrl?: string
}

export interface GitHubReleaseAsset {
  id: number
  name: string
  digest?: string
  state?: string
  browser_download_url?: string
  content_type?: string
  size?: number
}

export interface GitHubRelease {
  id: number
  tag_name: string
  name: string
  body: string | null
  html_url: string
  upload_url: string
  draft: boolean
  prerelease: boolean
  assets: GitHubReleaseAsset[]
}

export interface GitHubReleaseInput {
  tagName: string
  name: string
  body: string
  targetCommitish?: string
  draft?: boolean
  prerelease?: boolean
  generateReleaseNotes?: boolean
  previousTagName?: string
}

export interface GitHubReleaseUpdate {
  name?: string
  body?: string
  targetCommitish?: string
  draft?: boolean
  prerelease?: boolean
}

export interface GitHubReleaseAssetInput {
  filePath: string
  name?: string
  label?: string
  contentType?: string
}

export class GitHubClient {
  private readonly apiBase: string
  private readonly headers: Record<string, string>

  constructor(private readonly options: GitHubClientOptions) {
    this.apiBase = `${(options.apiBaseUrl ?? 'https://api.github.com').replace(/\/$/, '')}/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}`
    this.headers = {
      'accept': 'application/vnd.github+json',
      'authorization': `Bearer ${options.token}`,
      'x-github-api-version': API_VERSION
    }
  }

  async getReleaseByTag(tagName: string): Promise<GitHubRelease | null> {
    try {
      const release = await requestJson<GitHubRelease>(this.url(`releases/tags/${encodeURIComponent(tagName)}`), {
        headers: this.headers
      })
      if (!release || typeof release.tag_name !== 'string')
        throw new Error('Invalid GitHub release')
      return release
    }
    catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return null
      }
      throw error
    }
  }

  async tagCommit(tag: string): Promise<string | undefined> {
    interface Ref { object: { type: string, sha: string } }
    const path = tag.split('/').map(encodeURIComponent).join('/')
    if (!path || path.split('/').some(part => part === '.' || part === '..' || !part))
      throw new Error('Invalid tag')
    const read = (path: string) => requestJson<Ref>(this.url(path), { headers: this.headers })
    let { object } = await read(`git/ref/tags/${path}`)
    for (let i = 0; i < 8 && object.type === 'tag'; i++)
      object = (await read(`git/tags/${encodeURIComponent(object.sha)}`)).object
    return object.type === 'commit'
      ? object.sha
      : undefined
  }

  syncRelease(change: ReleaseChange, options: { readOnly?: boolean } = {}) {
    const { tagName } = change
    return syncRelease<GitHubRelease>(change, {
      read: async () => {
        const commit = await this.tagCommit(tagName)
        const value = await this.getReleaseByTag(tagName)
        if (value && (!Number.isSafeInteger(value.id) || value.id <= 0 || (value.body !== null && typeof value.body !== 'string')))
          throw new Error('Invalid GitHub release fields')
        return { commit, release: value && { tagName: value.tag_name, body: value.body ?? '', value } }
      },
      write: options.readOnly
        ? undefined
        : (body, existing) => existing
            ? this.updateRelease(existing.id, { body })
            : this.createRelease({
                tagName,
                name: change.name ?? tagName,
                body,
                targetCommitish: change.commit
              })
    })
  }

  /** Missing assets may be added independently. Never replace a file with different bytes. */
  async syncAsset(target: ReleaseTarget, input: GitHubReleaseAssetInput, options: { readOnly?: boolean } = {}) {
    const name = input.name ?? input.filePath.split(/[\\/]/).pop()
    if (!name)
      throw new Error('Missing asset name')
    const bytes = await readFile(input.filePath)
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    let current: GitHubRelease | null = null
    return syncResource<GitHubReleaseAsset>(async () => {
      if (!matchesCommit(target, await this.tagCommit(target.tagName)))
        return { status: 'conflict' }
      current = await this.getReleaseByTag(target.tagName)
      if (!current || current.tag_name !== target.tagName)
        return { status: 'conflict' }
      const matches = current.assets.filter(a => a.name === name)
      if (!matches.length)
        return { status: 'missing' }
      const asset = matches[0]!
      if (!asset.digest || asset.state !== 'uploaded')
        return { status: 'unknown' }
      if (matches.length !== 1 || asset.digest !== digest)
        return { status: 'conflict' }
      return { status: 'ready', value: asset }
    }, options.readOnly
      ? undefined
      : () => this.sendAsset(current!, { ...input, name }, bytes))
  }

  async createRelease(input: GitHubReleaseInput): Promise<GitHubRelease> {
    return requestJson<GitHubRelease>(this.url('releases'), {
      method: 'POST',
      headers: { ...this.headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        tag_name: input.tagName,
        name: input.name,
        body: input.body,
        target_commitish: input.targetCommitish,
        draft: input.draft ?? false,
        prerelease: input.prerelease ?? false,
        generate_release_notes: input.generateReleaseNotes,
        previous_tag_name: input.previousTagName
      })
    })
  }

  async updateRelease(id: number, input: GitHubReleaseUpdate): Promise<GitHubRelease> {
    return requestJson<GitHubRelease>(this.url(`releases/${id}`), {
      method: 'PATCH',
      headers: { ...this.headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(input.name !== undefined
          ? { name: input.name }
          : {}),
        ...(input.body !== undefined
          ? { body: input.body }
          : {}),
        ...(input.targetCommitish !== undefined
          ? { target_commitish: input.targetCommitish }
          : {}),
        ...(input.draft !== undefined
          ? { draft: input.draft }
          : {}),
        ...(input.prerelease !== undefined
          ? { prerelease: input.prerelease }
          : {})
      })
    })
  }

  async uploadReleaseAsset(release: GitHubRelease, input: GitHubReleaseAssetInput): Promise<GitHubReleaseAsset> {
    return this.sendAsset(release, input, await readFile(input.filePath))
  }

  private async sendAsset(release: GitHubRelease, input: GitHubReleaseAssetInput, body: Buffer): Promise<GitHubReleaseAsset> {
    const name = input.name ?? input.filePath.split(/[\\/]/).pop()
    if (!name) {
      throw new Error(`Cannot infer release asset name from ${input.filePath}`)
    }
    const url = new URL(release.upload_url.replace(/\{[^}]+\}$/, ''))
    url.searchParams.set('name', name)
    if (input.label !== undefined) {
      url.searchParams.set('label', input.label)
    }
    return requestJson<GitHubReleaseAsset>(url.toString(), {
      method: 'POST',
      headers: {
        ...this.headers,
        'content-type': input.contentType ?? 'application/octet-stream'
      },
      body
    })
  }

  private url(path: string): string {
    return `${this.apiBase}/${path.replace(/^\//, '')}`
  }
}

export function githubClientFromEnv(env: NodeJS.ProcessEnv = process.env): GitHubClient {
  const repository = env.GITHUB_REPOSITORY
  const token = env.GITHUB_TOKEN
  if (!repository || !token) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required')
  }
  const slash = repository.indexOf('/')
  if (slash <= 0 || slash === repository.length - 1) {
    throw new Error('GITHUB_REPOSITORY must be in owner/repository form')
  }
  return new GitHubClient({
    owner: repository.slice(0, slash),
    repo: repository.slice(slash + 1),
    token,
    ...(env.GITHUB_API_URL
      ? { apiBaseUrl: env.GITHUB_API_URL }
      : {})
  })
}
