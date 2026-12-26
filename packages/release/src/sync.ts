export type SyncResult<T> = { status: 'confirmed', value: T, action: 'unchanged' | 'written' } | { status: 'unknown' | 'conflict' }

export interface ReleaseTarget {
  tagName: string
  /** Full commit id. A ref name cannot be used for verification. */
  commit: string
}

export interface ManagedSection {
  start: string
  end: string
  content: string
  /** Reject another tag or owner using the same marker family. */
  prefix?: string
  append?: boolean
}

export type ReleaseChange = ReleaseTarget & {
  /** Set on creation. Existing names are preserved. */
  name?: string
} & ({ section: ManagedSection } | { body: string, owns: (body: string) => boolean })

/** Preserve every byte outside the markers. Never infer where a broken section ends. */
export function replaceSection(body: string, section: ManagedSection): string | undefined {
  const { start, end, content, prefix = start } = section
  if (!prefix.trim() || !end.trim() || !start.startsWith(prefix) || start.includes(end) || end.includes(prefix) || content.includes(prefix) || content.includes(end))
    return
  const block = [start, content, end].join('\n')
  const first = body.indexOf(prefix)
  const last = body.indexOf(end)
  if (first === -1 && last === -1) {
    if (!body || section.append) {
      return body
        ? `${body}\n\n${block}`
        : block
    }
    return
  }
  if (first < 0 || !body.startsWith(start, first) || last < first + start.length || body.lastIndexOf(prefix) !== first || body.lastIndexOf(end) !== last)
    return
  return body.slice(0, first) + block + body.slice(last + end.length)
}

export type Inspection<T> = { status: 'ready', value: T } | { status: 'missing' | 'conflict' | 'unknown' }

/** One attempt. A failed response still requires an independent read. */
export async function syncResource<T>(inspect: () => Promise<Inspection<T>>, write?: () => Promise<unknown>): Promise<SyncResult<T>> {
  let current: Inspection<T>
  try {
    current = await inspect()
  }
  catch { return { status: 'unknown' } }
  if (current.status === 'ready')
    return { status: 'confirmed', value: current.value, action: 'unchanged' }
  if (current.status !== 'missing')
    return { status: current.status }
  if (!write)
    return { status: 'unknown' }
  try {
    await write()
  }
  catch { /* Only a read can prove success after response loss. */ }
  try {
    const after = await inspect()
    if (after.status === 'ready')
      return { status: 'confirmed', value: after.value, action: 'written' }
    return {
      status: after.status === 'conflict'
        ? 'conflict'
        : 'unknown'
    }
  }
  catch { return { status: 'unknown' } }
}

export interface RemoteRelease<T> {
  tagName: string
  body: string
  value: T
}

export function matchesCommit(target: ReleaseTarget, sha: string | undefined) {
  return !!target.tagName.trim() && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(target.commit) && sha?.toLowerCase() === target.commit.toLowerCase()
}

export async function syncRelease<T>(change: ReleaseChange, api: {
  read: () => Promise<{ commit: string | undefined, release: RemoteRelease<T> | null }>
  write?: (body: string, existing?: T) => Promise<unknown>
}): Promise<SyncResult<T>> {
  let expected: string | undefined
  let previous: RemoteRelease<T> | null = null
  return syncResource<T>(async () => {
    const { commit, release } = await api.read()
    if (!matchesCommit(change, commit) || (release && release.tagName !== change.tagName))
      return { status: 'conflict' }
    if (expected !== undefined) {
      if (!release || release.body === previous?.body)
        return { status: 'unknown' }
      if (release.body !== expected)
        return { status: 'conflict' }
      return { status: 'ready', value: release.value }
    }
    previous = release
    if ('section' in change) {
      if (release && !release.body && !change.section.append)
        return { status: 'conflict' }
      expected = replaceSection(release?.body ?? '', change.section)
    }
    else if (change.owns(change.body) && (!release || change.owns(release.body))) {
      expected = change.body
    }
    if (expected === undefined)
      return { status: 'conflict' }
    if (release?.body === expected)
      return { status: 'ready', value: release.value }
    return { status: 'missing' }
  }, api.write && (() => api.write!(expected!, previous?.value)))
}
