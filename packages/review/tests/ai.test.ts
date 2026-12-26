import { createRequestBudget } from '@ci-kit/ai'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { calls, env, mock, reply } from '../../ai/tests/sdk-fixtures'
import { defineReview, reviewLoop } from '../src'
import { aiReviewer, aiReviser } from '../src/ai'
import { pass, rule, sample } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const model = {
  ai: { env },
  system: 'Test only',
  input: () => 'fixture'
}
const reviewer = aiReviewer({
  ...model,
  id: 'test',
  version: '1',
  rules: [
    {
      ...rule,
      kinds: ['image']
    }
  ],
  schema: () => z.strictObject({
    result: z.boolean(),
    evidence: z.string()
  })
})
const revise = aiReviser({
  ...model,
  schemaFor: () => z.string()
})
function submit(value: unknown) {
  return calls([
    'submit_reply',
    JSON.stringify(value)
  ])
}
const ok = {
  checks: {
    k0: { result: true, evidence: 'x' }
  }
}

it('uses real SDK tool schemas for each authorized check and candidate', async () => {
  const requests = mock(submit(ok), submit({
    changes: { k0: 'updated' }
  }), submit(ok))
  const review = defineReview({
    reviewers: [reviewer],
    policy: {
      ...pass,
      decide: ({ round }) => ({
        status: round === 1
          ? 'revise'
          : 'passed'
      })
    }
  })
  const result = await reviewLoop({
    version: '1',
    review,
    snapshot: sample(),
    limits: { maxReviews: 2, maxRevisions: 1, maxResearch: 0 },
    plan: () => ({
      action: 'patch',
      targets: ['figure'],
      issues: [],
      reason: 'test'
    }),
    revise,
    apply: ({ snapshot, candidate }) => ({
      ...snapshot,
      blocks: snapshot.blocks.map(block => block.id === 'figure'
        ? { ...block, value: candidate.figure }
        : block)
    })
  })
  expect(result.verified).toBe(true)
  expect(result.snapshot.blocks[2].value).toBe('updated')
  expect(result.usage).toEqual({
    requests: 3,
    input: 63,
    output: 12,
    unknown: false
  })
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[1].tools)).toContain('changes')
  expect(JSON.stringify(requests[1].tools)).not.toContain('figure')
})

it('refuses plain JSON and extra fields without losing token usage', async () => {
  mock(reply(JSON.stringify(ok)), submit({
    checks: { ...ok.checks, k1: ok.checks.k0 }
  }), submit({
    changes: { k0: 'new', k1: 'hidden' }
  }))
  const review = defineReview({
    reviewers: [reviewer],
    policy: pass
  })
  const snapshot = sample()
  const first = await review.run({ snapshot })
  const second = await review.run({ snapshot })
  for (const report of [first, second]) {
    expect(report.status).toBe('failed')
    expect(report.usage.input).toBe(21)
  }
  const record = vi.fn()
  await expect(revise({
    snapshot,
    review: first,
    plan: {
      action: 'patch',
      targets: ['title'],
      issues: [],
      reason: 'test'
    }
  }, record)).rejects.toMatchObject({ kind: 'output' })
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ requests: 1 }))
})

it('shares a single request across competing batches and reports exhaustion', async () => {
  const requests = mock(submit(ok))
  const budget = createRequestBudget(1)
  const review = defineReview({
    reviewers: [
      aiReviewer({
        ...model,
        ai: { env, budget },
        id: 'test',
        version: '1',
        batchSize: 1,
        rules: [rule],
        schema: () => z.strictObject({
          result: z.boolean(),
          evidence: z.string()
        })
      })
    ],
    concurrency: 2,
    policy: pass
  })
  const result = await reviewLoop({
    review,
    version: '1',
    snapshot: sample(),
    limits: { maxReviews: 1, maxRevisions: 0, maxResearch: 0 },
    plan: () => { throw new Error('unexpected') }
  })
  expect(requests).toHaveLength(1)
  expect(result.reason).toBe('budget-exhausted')
  expect(result.usage.requests).toBe(1)
})
