import type { Store } from '@ci-kit/pipeline'
import type { Reviewer } from '../src'
import { definePipeline, defineStage, memoryStore } from '@ci-kit/pipeline'
import { expect, it, vi } from 'vitest'
import { defineReview, reviewLoop } from '../src'
import { pipelineExecution } from '../src/pipeline'
import { checks, pass, reviewer, sample } from './helpers'

function fixture(run: Reviewer['run'], store: Store = memoryStore()) {
  const confirmRetry = vi.fn(() => false)
  const review = defineReview({
    reviewers: [
      { ...reviewer, batchSize: 1, run }
    ],
    policy: pass
  })
  const stage = defineStage({
    name: 'evaluate',
    effect: 'paid',
    stepsOnly: true,
    cache: false,
    run: ctx => review.run({
      snapshot: sample(),
      execution: pipelineExecution(ctx, { store, confirmRetry })
    })
  })
  const pipeline = definePipeline({
    name: 'test',
    stages: [stage]
  })
  return {
    stage,
    confirmRetry,
    run: () => pipeline.run({ runId: 'test', store })
  }
}

it('blocks unknown requests and resumes only confirmed work, with incremental usage', async () => {
  const calls: string[] = []
  const { stage, run, confirmRetry } = fixture(async (batch, usage) => {
    await usage.started?.('request-1')
    calls.push(batch.tasks[0].target)
    usage({ requests: 1, input: 4 })
    if (calls.length === 2)
      throw new Error('lost response')
    return checks(batch)
  })
  await expect(run()).rejects.toMatchObject({ code: 'paid-unknown' })
  await expect(run()).rejects.toMatchObject({ code: 'paid-unknown' })
  expect(calls).toEqual(['title', 'body'])
  expect(confirmRetry).toHaveBeenCalledWith(expect.objectContaining({
    path: 'evaluate/review-1',
    requestIds: ['request-1']
  }))
  confirmRetry.mockReturnValue(true)
  const resumed = await run()
  expect(calls).toEqual([
    'title',
    'body',
    'body',
    'figure',
    'summary'
  ])
  expect(resumed.get(stage).usage.requests).toBe(5)
  expect(resumed.report.usage.requests).toBe(3)
  expect((await run()).report.usage.requests ?? 0).toBe(0)
})

it('reconciles the whole review if the outer checkpoint was lost', async () => {
  const store = memoryStore()
  const put = store.put
  let failed = false
  store.put = async (key, raw) => {
    if (!failed && key.startsWith('checkpoints/') && JSON.parse(raw).record.state === 'done') {
      failed = true
      throw new Error('power loss')
    }
    return put(key, raw)
  }
  const callback = vi.fn(checks)
  const { run, stage } = fixture(callback, store)
  await expect(run()).rejects.toMatchObject({ code: 'paid-unknown' })
  const recovered = await run()
  expect(recovered.get(stage).status).toBe('passed')
  expect(recovered.report.events.some(event => event.status === 'reconciled')).toBe(true)
  expect(callback).toHaveBeenCalledTimes(4)
})

it('never treats missing coverage or corrupted journals as successful', async () => {
  const store = memoryStore()
  const callback = vi.fn(() => [])
  const { run, confirmRetry } = fixture(callback, store)
  await expect(run()).rejects.toMatchObject({ code: 'paid-unknown' })
  const read = store.read
  store.read = async key => key.startsWith('review/')
    ? 'corrupt'
    : read(key)
  confirmRetry.mockReturnValue(true)
  await expect(run()).rejects.toMatchObject({ code: 'paid-unknown' })
  expect(callback).toHaveBeenCalledTimes(1)
  expect(confirmRetry).not.toHaveBeenCalled()
})

it('persists the project plan, patch and second review as sibling steps', async () => {
  const store = memoryStore()
  const plan = vi.fn(() => ({
    action: 'patch' as const,
    targets: ['title'],
    issues: [],
    reason: 'fix'
  }))
  const revise = vi.fn(() => 'B')
  let interrupted = false
  const review = defineReview({
    reviewers: [reviewer],
    policy: {
      ...pass,
      decide: data => ({
        status: data.round === 1
          ? 'revise'
          : 'passed'
      })
    }
  })
  const stage = defineStage({
    name: 'flow',
    stepsOnly: true,
    effect: 'paid',
    cache: false,
    async run(ctx) {
      const execution = pipelineExecution(ctx, { store })
      const result = await reviewLoop({
        snapshot: sample(),
        version: '1',
        limits: { maxReviews: 2, maxRevisions: 1, maxResearch: 0 },
        plan,
        review,
        revise,
        execution,
        apply: ({ candidate }) => sample(candidate)
      })
      if (!interrupted) {
        interrupted = true
        throw new Error('stage result lost')
      }
      return result
    }
  })
  const pipeline = definePipeline({
    name: 'test',
    stages: [stage]
  })
  const run = () => pipeline.run({ runId: 'test', store })
  await expect(run()).rejects.toThrow()
  const result = await run()
  expect(result.get(stage).verified).toBe(true)
  expect(result.report.events.filter(event => event.status === 'reused').map(event => event.path)).toEqual([
    'flow/review-1',
    'flow/plan-1',
    'flow/patch-1',
    'flow/review-2'
  ])
  expect(plan).toHaveBeenCalledTimes(1)
  expect(revise).toHaveBeenCalledTimes(1)
})
