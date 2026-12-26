import type { LoopOptions, RevisionPlan } from '../src'
import { expect, it, vi } from 'vitest'
import { createSnapshot, defineReview, DOCUMENT, reviewLoop, verifyRevision } from '../src'
import { pass, reviewer, sample } from './helpers'

const patch: RevisionPlan = {
  action: 'patch',
  targets: ['title'],
  issues: [],
  reason: 'authorized'
}
const limits = { maxReviews: 3, maxRevisions: 2, maxResearch: 1 }
const options: LoopOptions<string> = {
  version: '1',
  snapshot: sample(),
  review: defineReview({
    reviewers: [reviewer],
    policy: {
      ...pass,
      decide: ({ round }) => ({
        status: round === 1
          ? 'revise'
          : 'passed'
      })
    }
  }),
  plan: () => patch,
  revise: (_, meter) => {
    meter({ requests: 1, input: 10, output: 3 })
    return 'B'
  },
  apply: ({ candidate }) => sample(candidate),
  limits
}

it('verifies actual changes and only rechecks the changed target', async () => {
  const result = await reviewLoop(options)
  expect(result.verified).toBe(true)
  const limited = await reviewLoop({
    ...options,
    limits: { ...limits, maxTokens: 13 }
  })
  expect(limited.reason).toBe('budget-exhausted')
  expect(limited.verified).toBe(false)
  expect(limited.last?.snapshot.hash).not.toEqual(limited.snapshot.hash)
  expect(result.history[0].diff?.changed).toEqual(['title'])
  expect(result.last?.reused).toHaveLength(3)
  expect(result.counts).toMatchObject({ reviews: 2, patches: 1, revisions: 1 })
  expect(result.usage).toMatchObject({ requests: 1, input: 10 })
})

it('rejects stale authorization, changes to structure, dependencies or sources', async () => {
  const before = sample()
  expect(() => verifyRevision({
    before,
    after: before,
    plan: patch,
    base: sample('B')
  })).toThrow('Stale')
  for (const blocks of [
    before.blocks.slice(1),
    [...before.blocks].reverse(),
    before.blocks.map(block => ({
      ...block,
      sources: ['S']
    }))
  ]) {
    const after = createSnapshot({ ...before, blocks })
    expect(() => verifyRevision({ before, after, plan: patch })).toThrow('Unauthorized')
  }
  await expect(reviewLoop({
    ...options,
    apply: () => sample('B', 2)
  })).rejects.toThrow('sources')
  await expect(reviewLoop({
    ...options,
    plan: () => ({ ...patch, action: 'rewrite' })
  })).rejects.toThrow('id')
})

it('checks the full replacement after an explicit rewrite', async () => {
  const result = await reviewLoop({
    ...options,
    plan: () => ({
      ...patch,
      action: 'rewrite',
      targets: [DOCUMENT]
    })
  })
  expect(result.counts.rewrites).toBe(1)
  expect(result.last?.checked).toHaveLength(4)
})

it('refreshes sources before revision and enforces independent limits', async () => {
  const research = vi.fn(() => sample('A', 2))
  const revise = vi.fn(options.revise!)
  const flow: LoopOptions<string> = {
    ...options,
    review: defineReview({
      reviewers: [reviewer],
      policy: {
        ...pass,
        decide: ({ round }) => ({
          status: round === 1
            ? 'research'
            : 'passed'
        })
      }
    }),
    plan: () => ({
      action: 'research',
      sources: ['S'],
      reason: 'update'
    }),
    research,
    revise
  }
  expect((await reviewLoop(flow)).counts).toMatchObject({ researches: 1, revisions: 0 })
  expect((await reviewLoop({
    ...flow,
    limits: { ...limits, maxResearch: 0 }
  })).reason).toBe('research-limit')
  expect((await reviewLoop({
    ...flow,
    limits: { ...limits, maxReviews: 1 }
  })).reason).toBe('review-limit')
  await expect(reviewLoop({ ...flow, plan: options.plan })).rejects.toThrow('Research')
  expect(research).toHaveBeenCalledTimes(1)
  expect(revise).not.toHaveBeenCalled()
})

it('stops on unchanged output, repeated states, manual intervention and exhausted limits', async () => {
  expect((await reviewLoop({
    ...options,
    revise: () => 'A'
  })).reason).toBe('no-progress')
  expect((await reviewLoop({
    ...options,
    plan: () => ({ action: 'manual', reason: 'pause' })
  })).reason).toBe('manual-required')
  expect((await reviewLoop({
    ...options,
    limits: { ...limits, maxRevisions: 0 }
  })).reason).toBe('revision-limit')
  const result = await reviewLoop({
    ...options,
    review: defineReview({
      reviewers: [reviewer],
      policy: {
        ...pass,
        decide: () => ({ status: 'revise' })
      }
    }),
    revise: ({ review }) => review.round === 1
      ? 'B'
      : 'A'
  })
  expect(result.reason).toBe('cycle-detected')
  expect(result.verified).toBe(false)
})
