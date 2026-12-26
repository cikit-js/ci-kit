import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmedFailure, definePipeline, defineStage, fileStore, memoryStore } from '../src'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ci-pipeline-enterprise-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

describe('enterprise publishing', () => {
  it('isolates test placeholders and resumes only the failed image before delivery', async () => {
    const write = vi.fn(() => ({
      title: 'daily',
      figures: ['cover', 'steps', 'results']
    }))
    const compose = defineStage({ name: 'compose', effect: 'paid', run: write })
    const check = vi.fn(() => true)
    const review = defineStage({
      name: 'review',
      requires: [compose],
      effect: 'paid',
      run(ctx) {
        if (!check())
          throw new Error('not approved')
        return ctx.get(compose)
      }
    })
    let reject = true
    const generate = vi.fn((figure: string) => {
      if (figure === 'results' && reject) {
        reject = false
        throw new ConfirmedFailure('provider rejected task')
      }
      return { path: `assets/${figure}.jpg` }
    })
    const illustrate = defineStage({
      name: 'illustrate',
      requires: [review],
      effect: 'paid',
      stepsOnly: true,
      async run(ctx) {
        const outputs = []
        for (const figure of ctx.get(review).figures) {
          const input = { figure, template: 'v1', model: 'fake' }
          const image = await ctx.step(`image-${figure}`, { effect: 'paid', input }, (step) => {
            step.usage({ requests: 1 })
            return generate(figure)
          })
          outputs.push(image)
        }
        return outputs
      },
      placeholder: ctx => ctx.get(review).figures.map(id => ({ path: `placeholder/${id}` }))
    })
    const upload = vi.fn(() => ({ mediaId: 'wx1' }))
    const draft = defineStage({
      name: 'draft',
      requires: [review, illustrate],
      effect: 'write',
      operation: { id: 'wechat-daily', target: 'drafts' },
      run(ctx) {
        expect(ctx.get(illustrate).map(i => i.path)).toEqual(['assets/cover.jpg', 'assets/steps.jpg', 'assets/results.jpg'])
        return upload()
      }
    })
    const pipeline = definePipeline({
      name: 'daily',
      stages: [compose, review, illustrate, draft],
      profiles: {
        normal: {},
        test: { illustrate: 'placeholder', draft: 'skip' }
      }
    })
    const store = memoryStore()
    const operations = fileStore(folder)
    const base = { runId: 'a', store, operations }
    expect(pipeline.preview('test').filter(s => s.effect === 'paid').map(s => s.name)).toEqual(['compose', 'review'])
    const test = await pipeline.run({ ...base, profile: 'test' })
    expect(test.get(illustrate)[0]?.path).toBe('placeholder/cover')
    expect(upload).not.toHaveBeenCalled()
    expect(generate).not.toHaveBeenCalled()

    const normal = { ...base, profile: 'normal' }
    await expect(pipeline.run(normal)).rejects.toMatchObject({ code: 'paid-rejected' })
    expect(write).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenCalledTimes(2)
    expect(upload).not.toHaveBeenCalled()
    const result = await pipeline.run(normal)
    expect(generate.mock.calls.flat()).toEqual(['cover', 'steps', 'results', 'results'])
    expect(result.report.usage.requests).toBe(1)
    expect(result.report.events.filter(e => e.status === 'reused').map(e => e.path))
      .toEqual([
        'compose',
        'review',
        'illustrate/image-cover',
        'illustrate/image-steps'
      ])
    expect(write).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenCalledTimes(2)
    expect(upload).toHaveBeenCalledOnce()
  })

  it('uses an imported verified receipt to repair just the release', async () => {
    const receipt = { id: 'wx1', verified: true }
    const archive = vi.fn(() => ({ release: 'r1' }))
    const stage = defineStage({
      name: 'archive',
      effect: 'write',
      input: receipt,
      operation: { id: 'archive-wx1', target: 'releases' },
      run: archive
    })
    const flow = definePipeline({
      name: 'archive-only',
      stages: [stage]
    })
    const result = await flow.run({
      runId: 'a',
      store: memoryStore(),
      operations: fileStore(folder)
    })
    expect(result.report.events.map(e => e.path)).toEqual(['archive'])
    expect(archive).toHaveBeenCalledOnce()
  })
})
