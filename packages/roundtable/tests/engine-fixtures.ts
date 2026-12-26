import type { LoadedRoundtable } from '../src/config'
import type { Seat } from '../src/seat'
import { readFrontmatter } from '../src/frontmatter'
import { parseSeat } from '../src/seat'

export function seat(source: string): Seat {
  return parseSeat(readFrontmatter(source, 'f.md'), 'f.md')
}

export const A = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
---
甲。
`)
export const B = seat(`---
id: b
role: 乙
identity:
  name: 阿乙
---
乙。
`)

export function loaded(seats: Seat[], overrides: { durationMs?: number, maxPoolTokens?: number, outputFields?: Record<string, string> } = {}): LoadedRoundtable {
  const enabled = seats.filter(item => item.enabled)
  return {
    table: {
      title: '测试',
      durationMs: overrides.durationMs ?? 3_000,
      maxPoolTokens: overrides.maxPoolTokens ?? 3000,
      threshold: 0.6,
      onVeto: 'abort',
      maxAttempts: 1,
      ...(overrides.outputFields
        ? { outputFields: overrides.outputFields }
        : {})
    },
    seats,
    byId: new Map(enabled.map(item => [item.id, item])),
    configDir: '/nowhere',
    fingerprint: 'sha256:test'
  }
}
