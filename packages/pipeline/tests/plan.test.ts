import type { Stage } from '../src'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { definePipeline, defineStage, memoryStore } from '../src'

function start() {
  return {
    runId: 'article-1',
    store: memoryStore()
  }
}

describe('preview and preflight', () => {
  it('checks the whole plan before touching any callback', async () => {
    const run = vi.fn(() => 'source')
    const a = defineStage({ name: 'collect', run })
    const b = defineStage({
      name: 'write',
      requires: [a],
      run
    })
    const cycle: Stage = { name: 'cycle', run }
    cycle.requires = [cycle]
    const cases: [Stage[], Record<string, 'skip' | 'placeholder'>, string][] = [
      [
        [a, a],
        {},
        'duplicate-stage'
      ],
      [
        [a, cycle],
        {},
        'invalid-dependency'
      ],
      [
        [b, a],
        {},
        'invalid-dependency'
      ],
      [
        [b],
        {},
        'invalid-dependency'
      ],
      [
        [a, b],
        { collect: 'skip' },
        'skipped-dependency'
      ],
      [
        [a],
        { absent: 'skip' },
        'invalid-decision'
      ],
      [
        [a],
        { collect: 'placeholder' },
        'missing-implementation'
      ],
      [
        [
          a,
          { name: 'draft', effect: 'write', run }
        ],
        {},
        'missing-operation'
      ],
      [
        [
          a,
          {
            name: 'draft',
            effect: 'write',
            operation: { id: 'x', target: 'wechat' },
            run
          }
        ],
        {},
        'durable-store-required'
      ]
    ]
    for (const [stages, choices, code] of cases) {
      const flow = definePipeline({
        name: 'daily',
        stages,
        profiles: { production: choices }
      })
      await expect(flow.run(start())).rejects.toMatchObject({ code })
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('propagates placeholder provenance through intermediate stages', () => {
    const image = defineStage({
      name: 'image',
      effect: 'paid',
      run: () => 'url',
      placeholder: () => 'preview'
    })
    const html = defineStage({
      name: 'html',
      requires: [image],
      run: ctx => ctx.get(image)
    })
    const write = defineStage({
      name: 'archive',
      requires: [html],
      effect: 'write',
      operation: { target: 'release-preview', id: 'preview' },
      run: () => 'receipt'
    })
    const profiles = {
      test: { image: 'placeholder' }
    } as const
    const preview = (last: Stage) => definePipeline({
      name: 'demo',
      profiles,
      stages: [image, html, last]
    }).preview('test')
    expect(() => preview(write)).toThrow('unsafe-preview')
    expect(preview({ ...write, previewTarget: 'release-preview' }).at(-1)).toMatchObject({
      effect: 'write',
      preview: true,
      target: 'release-preview'
    })
  })

  it('only returns outputs for completed direct dependencies and isolates their values', async () => {
    const source = defineStage({
      name: 'source',
      run: () => ({ title: 'Hello' })
    })
    const view = defineStage({
      name: 'view',
      requires: [source],
      run(ctx) {
        const article = ctx.get(source)
        expectTypeOf(article.title).toEqualTypeOf<string>()
        article.title = 'changed'
        return ctx.get(source).title
      }
    })
    const wrong = defineStage({
      name: 'wrong',
      requires: [view],
      run: ctx => ctx.get(source)
    })
    const flow = definePipeline({
      name: 'data',
      stages: [source, view, wrong],
      profiles: {
        production: {},
        demo: { wrong: 'skip' }
      }
    })
    await expect(flow.run(start())).rejects.toMatchObject({ code: 'undeclared-dependency' })
    const result = await flow.run({
      ...start(),
      profile: 'demo'
    })
    expect(result.get(view)).toBe('Hello')
    expect(() => result.get(wrong)).toThrow('missing-output')
  })

  it('rejects duplicate names and stronger step effects before the callback', async () => {
    const call = vi.fn()
    const duplicate = defineStage({
      name: 'check',
      async run(ctx) {
        await ctx.step('one', {}, () => 1)
        await ctx.step('one', {}, call)
      }
    })
    const unsafe = defineStage({
      name: 'read',
      effect: 'read',
      run: ctx => ctx.step('charge', { effect: 'paid' }, call)
    })
    for (const stage of [duplicate, unsafe]) {
      await expect(definePipeline({
        name: 'demo',
        stages: [stage]
      }).run(start())).rejects.toThrow()
    }
    expect(call).not.toHaveBeenCalled()
  })
})
