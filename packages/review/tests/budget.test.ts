import type { Reviewer } from '../src'
import { createRequestBudget } from '@ci-kit/ai'
import { definePipeline, defineStage, memoryStore } from '@ci-kit/pipeline'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { calls, env, mock, reply } from '../../ai/tests/sdk-fixtures'
import { BudgetExceeded, defineReview, reviewLoop } from '../src'
import { aiReviewer, aiReviser } from '../src/ai'
import { pipelineExecution } from '../src/pipeline'
import { checks, pass, reviewer, rule, sample } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const model = {
  system: 'test',
  input: () => 'test'
}
function success() {
  return calls([
    'submit_reply',
    JSON.stringify({
      checks: {
        k0: { result: true, evidence: 'checked' }
      }
    })
  ])
}

function flow() {
  const store = memoryStore()
  const confirmRetry = vi.fn(() => false)
  function run(check: Reviewer) {
    const review = defineReview({
      concurrency: 2,
      reviewers: [check],
      policy: pass
    })
    const stage = defineStage({
      name: 'review',
      effect: 'paid',
      stepsOnly: true,
      run: ctx => review.run({
        snapshot: sample(),
        execution: pipelineExecution(ctx, { store, confirmRetry })
      })
    })
    return definePipeline({
      name: 'test',
      stages: [stage]
    }).run({ store, runId: 'a' })
  }
  return { run, confirmRetry }
}

function sdk(limit: number, credentials: NodeJS.ProcessEnv = env, repair = false) {
  return aiReviewer({
    ...model,
    ai: {
      env: credentials,
      budget: createRequestBudget(limit)
    },
    version: '1',
    id: 'test',
    batchSize: 1,
    repair,
    rules: [rule],
    schema: () => z.strictObject({
      result: z.boolean(),
      evidence: z.string()
    })
  })
}

it('keeps zero-request budget and configuration stops recoverable without approval', async () => {
  const requests = mock(success(), success(), success(), success())
  const { run, confirmRetry } = flow()
  for (const [check, code] of [
    [
      sdk(0),
      'budget-exhausted'
    ],
    [
      sdk(1, { ...env, AI_API_KEY: '' }),
      'invalid-config'
    ]
  ] as const) {
    await expect(run(check)).rejects.toMatchObject({
      code,
      report: {
        status: 'failed',
        usage: { requests: 0 }
      }
    })
    expect(requests).toHaveLength(0)
  }
  const result = await run(sdk(4))
  expect(result.report.usage.requests).toBe(4)
  expect(confirmRetry).not.toHaveBeenCalled()
})

it('preserves successful concurrent batches and charges only the remaining work', async () => {
  const requests = mock(success(), success(), success(), success())
  const { run, confirmRetry } = flow()
  await expect(run(sdk(1))).rejects.toMatchObject({
    code: 'budget-exhausted',
    report: {
      usage: { requests: 1, input: 21 }
    }
  })
  const resumed = await run(sdk(3))
  expect(resumed.report.usage).toEqual({ requests: 3, input: 63, output: 12 })
  expect((await run(sdk(0))).report.usage.requests ?? 0).toBe(0)
  expect(requests).toHaveLength(4)
  expect(confirmRetry).not.toHaveBeenCalled()
})

it('keeps paid invalid output blocked when an attempted repair hits its budget', async () => {
  const requests = mock(reply('missing reply tool'))
  const { run, confirmRetry } = flow()
  await expect(run(sdk(1, env, true))).rejects.toMatchObject({
    code: 'paid-invalid',
    report: {
      usage: { requests: 1 }
    }
  })
  await expect(run(sdk(4, env, true))).rejects.toMatchObject({ code: 'paid-invalid' })
  expect(requests).toHaveLength(1)
  expect(confirmRetry).toHaveBeenCalledOnce()
})

it('never lets a budget failure hide another unknown request', async () => {
  const { run, confirmRetry } = flow()
  const check: Reviewer = {
    ...reviewer,
    batchSize: 1,
    run: async (batch, meter) => {
      if (batch.tasks[0].target === 'title')
        throw new BudgetExceeded()
      await meter.started?.('pending')
      throw new Error('interrupted')
    }
  }
  await expect(run(check)).rejects.toMatchObject({ code: 'paid-unknown' })
  await expect(run(check)).rejects.toMatchObject({ code: 'paid-unknown' })
  expect(confirmRetry).toHaveBeenCalledOnce()
})

it.each(['patch', 'research'] as const)('recovers a blocked %s without replaying the first review', async (action) => {
  const store = memoryStore()
  const requests = mock(calls(['submit_reply', '{"changes":{"k0":"B"}}']))
  const check = vi.fn(checks)
  const review = defineReview({
    reviewers: [
      { ...reviewer, run: check }
    ],
    policy: {
      ...pass,
      decide: ({ round }) => ({
        status: round === 1
          ? 'revise'
          : 'passed'
      })
    }
  })
  async function run(limit: number) {
    const stage = defineStage({
      name: 'loop',
      effect: 'paid',
      stepsOnly: true,
      run: ctx => reviewLoop<Readonly<Record<string, string>>>({
        version: '1',
        snapshot: sample(),
        review,
        execution: pipelineExecution(ctx, { store }),
        limits: { maxReviews: 2, maxRevisions: 1, maxResearch: 1 },
        plan: () => action === 'patch'
          ? {
              action,
              reason: 'test',
              targets: ['title'],
              issues: []
            }
          : {
              action,
              reason: 'test',
              sources: ['S']
            },
        revise: aiReviser({
          ...model,
          ai: {
            env,
            budget: createRequestBudget(limit)
          },
          schemaFor: () => z.string()
        }),
        apply: ({ candidate }) => sample(candidate.title),
        research() {
          if (!limit)
            throw new BudgetExceeded()
          return sample('A', 2)
        }
      })
    })
    const result = await definePipeline({
      name: 'test',
      stages: [stage]
    }).run({ runId: 'loop', store })
    return result.get(stage)
  }
  await expect(run(0)).rejects.toMatchObject({ code: 'budget-exhausted', path: `loop/${action}-1` })
  expect((await run(1)).verified).toBe(true)
  expect(check).toHaveBeenCalledTimes(2)
  expect(requests).toHaveLength(action === 'patch'
    ? 1
    : 0)
})
