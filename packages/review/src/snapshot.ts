import { createHash } from 'node:crypto'

export interface Source {
  id: string
  value: unknown
}

export interface Block extends Source {
  kind: string
  dependencies?: readonly string[]
  sources?: readonly string[]
}

export interface Snapshot {
  blocks: readonly Block[]
  sources: readonly Source[]
  hash: string
  sourcesHash: string
}

export const DOCUMENT = '$document'

export function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition)
    throw new Error(message)
}

export function nonempty(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim())
}

export function unique(ids: readonly string[], allowed?: Set<string>) {
  requireValid(Array.isArray(ids) && ids.every(id => nonempty(id) && (!allowed || allowed.has(id))) && new Set(ids).size === ids.length, 'Invalid, duplicate or unknown id')
  return new Set(ids)
}

/** Clone and freeze plain JSON, including nested values used by project callbacks. */
export function immutable<T>(value: T, stack = new Set<object>()): T {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value))
    return value
  requireValid(typeof value === 'object' && !stack.has(value), 'Expected acyclic JSON')
  stack.add(value)
  const array = Array.isArray(value)
  requireValid(array || [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'Expected plain JSON')
  const keys = Object.keys(value)
  requireValid(Reflect.ownKeys(value).length === keys.length + Number(array) && (!array || keys.length === value.length), 'Lossy JSON')
  const result = array
    ? Array.from(value, entry => immutable(entry, stack))
    : Object.fromEntries(keys.sort().map(key => [
        key,
        immutable(Reflect.get(value, key), stack)
      ]))
  stack.delete(value)
  return Object.freeze(result) as T
}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(immutable(value))).digest('hex')
}

export function createSnapshot(input: { blocks: readonly Block[], sources?: readonly Source[] }): Snapshot {
  const { blocks, sources } = immutable({ blocks: input.blocks, sources: input.sources ?? [] })
  const ids = unique(blocks.map(block => block.id))
  const refs = unique(sources.map(source => source.id))
  requireValid(!ids.has(DOCUMENT) && sources.every(source => Object.hasOwn(source, 'value')), 'Invalid source or reserved block id')
  for (const block of blocks) {
    requireValid(nonempty(block.kind) && Object.hasOwn(block, 'value'), 'Invalid block')
    unique(block.dependencies ?? [], ids)
    unique(block.sources ?? [], refs)
  }
  return Object.freeze({
    blocks,
    sources,
    hash: digest(blocks),
    sourcesHash: digest(sources)
  })
}

function changes(before: readonly Source[], after: readonly Source[]) {
  const old = new Map(before.map(item => [
    item.id,
    digest(item)
  ]))
  const current = new Set(after.map(item => item.id))
  const common = [
    ...old.keys()
  ].filter(id => current.has(id))
  const remaining = [...current].filter(id => old.has(id))
  return {
    added: [...current].filter(id => !old.has(id)),
    removed: [
      ...old.keys()
    ].filter(id => !current.has(id)),
    moved: remaining.filter((id, index) => id !== common[index]),
    changed: after.filter(item => old.has(item.id) && digest(item) !== old.get(item.id)).map(item => item.id)
  }
}

export function compareSnapshots(before: Snapshot | undefined, after: Snapshot) {
  return {
    ...changes(before?.blocks ?? [], after.blocks),
    sources: changes(before?.sources ?? [], after.sources)
  }
}
