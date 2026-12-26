import type { Seat } from './seat'

export type MeetingMode = 'conversation' | 'proposal' | 'review'
export type OutputStrategy = 'merge' | 'single'
export interface Limits {
  minStatements?: number
  maxStatements?: number
}
export interface DiscussionPolicy {
  opening?: { seat: string, timeoutMs: number, fallback: 'continue' | 'abort' }
  speaking?: Limits & { first?: string, subsequent?: string, closing?: string }
}

function fields(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('discussion expects a mapping')
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw new Error(`Unknown discussion key ${key}`)
  }
  return value as Record<string, unknown>
}

export function limits(data: Record<string, unknown>): Limits {
  const result: Limits = {}
  for (const key of ['minStatements', 'maxStatements'] as const) {
    const value = data[key]
    if (value === undefined)
      continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (key === 'minStatements'
      ? 0
      : 1)) {
      throw new Error(`Invalid ${key}`)
    }
    result[key] = value
  }
  if ((result.minStatements ?? 0) > (result.maxStatements ?? Infinity))
    throw new Error('minStatements exceeds maxStatements')
  return result
}

export function speakingFor(seat: Seat, policy?: DiscussionPolicy) {
  const speaking = policy?.speaking
  const effective = {
    minStatements: seat.seat.minStatements ?? speaking?.minStatements ?? 0,
    maxStatements: seat.seat.maxStatements ?? speaking?.maxStatements
  }
  limits(effective)
  return {
    ...speaking,
    ...effective
  }
}

export function parsePolicy(value: unknown) {
  const config = fields(value, ['opening', 'speaking'])
  const result: DiscussionPolicy = {}
  if (config.opening !== undefined) {
    const data = fields(config.opening, ['seat', 'timeoutMs', 'fallback'])
    const { seat, timeoutMs = 15000, fallback = 'continue' } = data
    if (typeof seat !== 'string' || !seat.trim() || typeof timeoutMs !== 'number'
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647
      || (fallback !== 'continue' && fallback !== 'abort')) {
      throw new Error('Invalid opening seat, timeoutMs or fallback')
    }
    result.opening = { seat, timeoutMs, fallback }
  }
  if (config.speaking !== undefined) {
    const data = fields(config.speaking, [
      'first',
      'subsequent',
      'closing',
      'minStatements',
      'maxStatements'
    ])
    result.speaking = limits(data)
    for (const key of ['first', 'subsequent', 'closing'] as const) {
      const hint = data[key]
      if (hint === undefined)
        continue
      if (typeof hint !== 'string' || !hint.trim())
        throw new Error(`Expected speaking.${key} to be a nonempty string`)
      result.speaking[key] = hint.trim()
    }
  }
  return result
}
