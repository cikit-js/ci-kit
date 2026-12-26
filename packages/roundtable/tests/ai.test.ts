import type { UsageDelta } from '../src'
import { join } from 'node:path'
import { createRequestBudget } from '@ci-kit/ai'
import { afterEach, expect, it, vi } from 'vitest'
import { calls, env, mock, schema } from '../../ai/tests/sdk-fixtures'
import { resumeRoundtable, runRoundtable } from '../src'
import { SEATS, TABLE } from './e2e-fixtures'
import { cleanupScratch, makeConfig } from './helpers'

afterEach(cleanupScratch)
afterEach(() => vi.unstubAllGlobals())

it('lets only one concurrent seat use the last request and never converts a budget stop into approval', async () => {
  const configDir = await makeConfig({
    table: TABLE,
    seats: { 'a.md': SEATS['grom.md'], 'b.md': SEATS['jaina.md'] }
  })
  const requests = mock(calls(['finish_speaking', '{"speech":"ready"}']))
  const total = createRequestBudget(5)
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    env,
    ai: {
      provider: 'minimax-cn',
      model: 'test-model',
      budget: total.child(1)
    }
  })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('test-model')
  expect(total.remaining).toBe(4)
  expect(result.record.verdict.passed).toBe(false)
  expect(result.summary).toMatchObject({
    status: 'aborted',
    reason: 'budget-exhausted',
    metrics: { requests: 1 }
  })
})

it('does not stack transport retries or repeat unknown network failures', async () => {
  const configDir = await makeConfig({
    table: TABLE.replace('maxAttempts: 2', 'maxAttempts: 1'),
    seats: {
      'a.md': SEATS['grom.md'].replace('seat:', 'seat:\n  fallback: retry')
    }
  })
  const send = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
  vi.stubGlobal('fetch', send)
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    env
  })
  expect(send).toHaveBeenCalledTimes(1)
  expect(result.summary.metrics.requests).toBe(1)
})

it('meters tool steps once per HTTP request and never replays usage on resume', async () => {
  const configDir = await makeConfig({
    table: TABLE,
    seats: {
      'a.md': SEATS['grom.md'].replace('seat:', 'seat:\n  tools:\n    - read')
    }
  })
  const requests = mock(calls(['read']), calls(['read']), calls(['finish_speaking', '{"speech":"done"}']))
  const usage: UsageDelta[] = []
  const options = {
    configDir,
    env,
    tools: {
      read: {
        name: 'read',
        description: 'lookup',
        parameters: schema,
        execute: () => 'source'
      }
    },
    ai: {
      budget: createRequestBudget(3)
    },
    onUsage: (delta: UsageDelta) => usage.push(delta)
  }
  const result = await runRoundtable({
    ...options,
    outDir: join(configDir, 'out')
  })
  expect(requests).toHaveLength(3)
  expect(result.summary.metrics).toMatchObject({
    requests: 3,
    statements: 1,
    toolCalls: 2,
    inputTokens: 63,
    outputTokens: 12,
    usageComplete: true
  })
  await resumeRoundtable({ ...options, runDir: result.runDir })
  expect(usage).toEqual([
    {
      requests: 3,
      input: 63,
      output: 12,
      unknown: false
    }
  ])
})
