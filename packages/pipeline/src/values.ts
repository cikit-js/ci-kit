import type { Report } from './types'
import { createHash } from 'node:crypto'

export class PipelineError extends Error {
  report?: Report

  constructor(readonly code: string, readonly path?: string, readonly recovery?: string) {
    super(path
      ? `${path}: ${code}`
      : code)
    this.name = 'PipelineError'
  }
}

/** The caller has positive evidence that the paid operation did not complete. */
export class ConfirmedFailure extends Error {}

/** For adapters with a durable per-call journal and a matching recover handler. */
export class PaidInterruption extends Error {
  constructor(readonly code: 'budget-exhausted' | 'invalid-config' | 'paid-invalid') {
    super(code)
  }
}

export function identifier(id: string) {
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || ['.', '..'].includes(id))
    throw new PipelineError('invalid-id')
  return id
}

// Restrict stored inputs and results to lossless JSON. Binary assets use references.
function canonical(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
    return value
  if (typeof value !== 'object' || seen.has(value))
    throw new PipelineError('non-json-value')
  seen.add(value)
  try {
    if (Array.isArray(value))
      return Array.from(value, item => canonical(item, seen))
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && prototype !== Object.prototype)
      throw new PipelineError('non-json-value')
    const entries = Object.entries(value).sort(([a], [b]) => a < b
      ? -1
      : a > b
        ? 1
        : 0)
    return Object.fromEntries(entries.map(([k, v]) => [
      k,
      canonical(v, seen)
    ]))
  }
  finally {
    seen.delete(value)
  }
}

export function encode(value: unknown) {
  return JSON.stringify(canonical(value, new Set()))
}

export function hash(value: unknown) {
  return createHash('sha256').update(encode(value)).digest('hex')
}

export function pack(value: unknown) {
  return value === undefined
    ? []
    : [value]
}

export function snapshot<T>(value: T): T {
  return value === undefined
    ? value
    : JSON.parse(encode(value))
}

export function seal(record: object) {
  return encode({
    record,
    checksum: hash(record)
  })
}

export function unseal<T>(data: string): T {
  try {
    const { record, checksum } = JSON.parse(data)
    if (record && hash(record) === checksum)
      return record
  }
  catch {}
  throw new PipelineError('corrupt-record')
}
