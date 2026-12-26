import { describe, expect, it, vi } from 'vitest'
import { definePipeline, defineStage, memoryStore } from '../src'

function personal(options: { approveFirst?: boolean, interrupt?: boolean } = {}) {
  const write = vi.fn(() => ({
    title: 'flash-debug',
    body: ['install', 'unlimited replay']
  }))
  const inspect = vi.fn((scope: string[], round: number) => ({
    scope,
    approved: Boolean(options.approveFirst || round > 1)
  }))
  const patch = vi.fn(() => 'up to 2000 events')
  const render = vi.fn((title: string) => title)
  const select = defineStage({
    name: 'select',
    run: () => 'flash-debug'
  })
  const compose = defineStage({
    name: 'compose',
    requires: [select],
    effect: 'paid',
    stepsOnly: true,
    async run(ctx) {
      const input = {
        topic: ctx.get(select),
        revision: '717a8b6'
      }
      let article = await ctx.step('write', { input, effect: 'paid' }, write)
      let scope = ['title', 'paragraph0', 'paragraph1']
      for (let round = 1; round <= 3; round++) {
        const audit = { article, scope, rules: 1 }
        const result = await ctx.step(`review-${round}`, { input: audit, effect: 'paid' }, (step) => {
          step.usage({ input: 10, output: 2, requests: 1 })
          return inspect(scope, round)
        })
        if (result.approved)
          return article
        article = await ctx.step(`revise-${round}`, {
          input: { article, result },
          effect: 'paid'
        }, () => ({
          ...article,
          body: [
            article.body[0]!,
            patch()
          ]
        }))
        scope = ['paragraph1']
        if (options.interrupt) {
          options.interrupt = false
          throw new Error('stopped before review')
        }
      }
      throw new Error('not approved')
    }
  })
  const publishable = defineStage({
    name: 'render',
    requires: [compose],
    run: ctx => render(ctx.get(compose).title)
  })
  const flow = definePipeline({
    name: 'personal',
    stages: [select, compose, publishable]
  })
  return {
    flow,
    compose,
    write,
    inspect,
    patch,
    render
  }
}

describe('personal article review', () => {
  it('stops immediately after first approval', async () => {
    const { flow, patch } = personal({ approveFirst: true })
    const run = await flow.run({
      runId: 'draft',
      store: memoryStore()
    })
    expect(run.report.events.map(e => e.path)).toEqual([
      'select',
      'compose',
      'compose/write',
      'compose/review-1',
      'render'
    ])
    expect(patch).not.toHaveBeenCalled()
  })

  it('resumes a patched article and charges only for the changed paragraph review', async () => {
    const { flow, compose, write, inspect, patch, render } = personal({ interrupt: true })
    const options = {
      runId: 'draft',
      store: memoryStore()
    }
    await expect(flow.run(options)).rejects.toThrow('execution-failed')
    expect(render).not.toHaveBeenCalled()
    const result = await flow.run(options)
    expect(write).toHaveBeenCalledOnce()
    expect(patch).toHaveBeenCalledOnce()
    expect(inspect.mock.calls).toEqual([
      [
        ['title', 'paragraph0', 'paragraph1'],
        1
      ],
      [
        ['paragraph1'],
        2
      ]
    ])
    expect(result.report.usage).toEqual({ input: 10, output: 2, requests: 1 })
    expect(result.report.events.filter(e => e.status === 'reused').map(e => e.path))
      .toEqual([
        'select',
        'compose/write',
        'compose/review-1',
        'compose/revise-1'
      ])
    expect(result.get(compose).body[1]).toBe('up to 2000 events')
    expect(render).toHaveBeenCalledOnce()
  })
})
