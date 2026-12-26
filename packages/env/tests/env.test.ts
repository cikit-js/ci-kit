import { expect, it } from 'vitest'
import { applyEnv, parseEnv, redact, toShellExports } from '../src'

it('preserves JSON, quotes, equals and empty values without changing the source entries', () => {
  const entries = parseEnv(`# test
CONFIG='{"mode":"a=b"}'
Api_Token="abcdef-123456"
EMPTY=
LABEL=it's ready`)
  const target = {}
  applyEnv(entries, target)
  expect(target).toEqual({
    CONFIG: '{"mode":"a=b"}',
    Api_Token: 'abcdef-123456',
    EMPTY: '',
    LABEL: 'it\'s ready'
  })
  expect(toShellExports(entries)).toContain('export LABEL=\'it\'\\\'\'s ready\'')
  expect(redact(entries, ['token'])[1].value).toBe('abcd*****3456')
  expect(entries[1].value).toBe('abcdef-123456')
})

it('validates shell identifiers only when generating exports', () => {
  const bad = [
    { key: 'bad key', value: 'value' }
  ]
  expect(() => toShellExports(bad)).toThrow('Invalid environment')
  const target = {}
  applyEnv(bad, target)
  expect(target).toEqual({ 'bad key': 'value' })
})
