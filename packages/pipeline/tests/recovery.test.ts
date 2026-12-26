import type { Store } from '../src'
import { describe, expect, it, vi } from 'vitest'
import { definePipeline, defineStage, formatReport, memoryStore, PipelineError, readReport } from '../src'

describe('checkpoints and metering', () => {
  it('requires confirmation before regenerating a missing paid asset', async () => {
    let exists = false
    const generate = vi.fn(() => {
      exists = true
      return 'cover.jpg'
    })
    const stage = defineStage({
      name: 'cover',
      effect: 'paid',
      validate: () => exists,
      run: generate
    })
    const flow = definePipeline({
      name: 'daily',
      stages: [stage]
    })
    const options = {
      store: memoryStore(),
      runId: 'one'
    }
    await flow.run(options)
    exists = false
    const error = await flow.run(options).catch(e => e as PipelineError)
    if (!(error instanceof PipelineError))
      throw new Error('expected failure')
    expect(error.code).toBe('paid-invalid')
    expect(generate).toHaveBeenCalledOnce()
    await flow.run({
      ...options,
      retry: [error.recovery!]
    })
    exists = false
    await expect(flow.run({
      ...options,
      retry: [error.recovery!]
    })).rejects.toThrow('paid-invalid')
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('invalidates affected artifacts only and checks old values with the current validator', async () => {
    const store = memoryStore()
    const calls = { source: 0, compose: 0, layout: 0 }
    function create(version: string, valid: boolean, reverse = false) {
      const source = defineStage({
        name: 'source',
        effect: 'read',
        cache: false,
        run() {
          calls.source++
          return reverse
            ? { b: 'y', a: 'x' }
            : { a: 'x', b: 'y' }
        }
      })
      const compose = defineStage({
        name: 'compose',
        requires: [source],
        run: () => ++calls.compose
      })
      const layout = defineStage({
        name: 'layout',
        requires: [compose],
        version,
        validate: value => valid || value === 3,
        run: () => ++calls.layout
      })
      return definePipeline({
        name: 'daily',
        stages: [source, compose, layout]
      }).run({ store, runId: 'one' })
    }
    await create('v1', true)
    await create('v1', true, true)
    await create('v2', true)
    await create('v2', false)
    expect(calls).toEqual({ source: 4, compose: 1, layout: 3 })
  })

  it('counts reported usage only once and keeps old reports free of business data', async () => {
    const store = memoryStore()
    let time = 0
    const stage = defineStage({
      name: 'compose',
      effect: 'paid',
      run: ctx => ctx.step('write', { effect: 'paid', input: 'private' }, (step) => {
        time += 40
        step.usage({ input: 12, output: 23, requests: 2 })
        return 'secret article'
      })
    })
    const pipeline = definePipeline({
      name: 'weekly',
      stages: [stage]
    })
    const options = {
      store,
      runId: 'draft',
      now: () => time
    }
    const first = await pipeline.run(options)
    expect(first.report.usage).toEqual({ input: 12, output: 23, requests: 2 })
    expect(first.report.durationMs).toBe(40)
    const second = await pipeline.run(options)
    expect(second.report.usage).toEqual({})
    expect(second.report.events).toHaveLength(1)
    expect(second.report.events[0]?.status).toBe('reused')
    expect(second.report.attempt).toBe(2)
    expect(await readReport(store, 'weekly', 'draft', 1)).toEqual(first.report)
    expect(JSON.stringify(first.report)).not.toMatch(/private|secret/)
    expect(formatReport(second.report)).toContain('compose reused')
  })

  it('requires a fresh confirmation for every uncertain paid attempt', async () => {
    const run = vi.fn(() => {
      throw new Error('sensitive transport detail')
    })
    const stage = defineStage({ name: 'illustrate', effect: 'paid', run })
    const flow = definePipeline({
      name: 'paid',
      stages: [stage]
    })
    const options = {
      store: memoryStore(),
      runId: 'daily'
    }
    const first = await flow.run(options).catch(e => e as PipelineError)
    if (!(first instanceof PipelineError))
      throw new Error('expected failure')
    expect(first.report?.usage.unknown).toBe(true)
    expect(JSON.stringify(first.report)).not.toContain('sensitive')
    await expect(flow.run(options)).rejects.toMatchObject({ code: 'paid-unknown' })
    expect(run).toHaveBeenCalledTimes(1)
    const retry = [first.recovery!]
    await expect(flow.run({ ...options, retry })).rejects.toMatchObject({ code: 'paid-unknown' })
    await expect(flow.run({ ...options, retry })).rejects.toMatchObject({ code: 'paid-unknown' })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('recomputes corrupt pure results but blocks uncertain paid work', async () => {
    const inner = memoryStore()
    const store: Store = {
      ...inner,
      read: async key => key.startsWith('checkpoints/')
        ? '{bad'
        : inner.read(key)
    }
    const run = vi.fn(() => 'ok')
    const local = defineStage({ name: 'local', run })
    const paid = defineStage({ name: 'model', effect: 'paid', run })
    const flow = definePipeline({
      name: 'demo',
      stages: [local, paid]
    })
    await expect(flow.run({ store, runId: 'one' })).rejects.toMatchObject({ code: 'paid-corrupt' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a step with no stable input and bounds retries to reads', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('read failed')).mockResolvedValue(2)
    const source = defineStage({
      name: 'refresh',
      effect: 'read',
      cache: false,
      run: ctx => ctx.step('latest', { effect: 'read', retries: 1 }, read)
    })
    const flow = definePipeline({
      name: 'test',
      stages: [source]
    })
    const options = {
      runId: 'one',
      store: memoryStore()
    }
    await flow.run(options)
    await flow.run(options)
    expect(read).toHaveBeenCalledTimes(3)
  })
})
