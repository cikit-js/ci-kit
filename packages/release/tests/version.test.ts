import { expect, it } from 'vitest'
import { bumpVersion } from '../src'

it('rejects invalid values from untyped callers without generating a tag', () => {
  for (const version of [
    '1..3',
    '-1.0.0',
    '0.0.1e2',
    '1.1.9007199254740991'
  ])
    expect(() => bumpVersion(version, 'patch')).toThrow()
  expect(() => bumpVersion('1.0.0', 'unknown' as 'patch')).toThrow()
})
