import type { Store, Verification } from '../src'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { confirmOperation, definePipeline, defineStage, fileStore, memoryStore, PipelineError } from '../src'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ci-pipeline-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const receipt = { mediaId: 'draft-a' }
const id = 'draft-238'
type Receipt = typeof receipt
function pipeline(run: () => Promise<Receipt>, reconcile?: () => Verification<Receipt>, input = 'approved') {
  const draft = defineStage({
    name: 'draft',
    effect: 'write',
    operation: { id, target: 'wechat', reconcile },
    input,
    run
  })
  return definePipeline({
    name: 'content',
    stages: [draft]
  })
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.catch(e => e)
  expect(error).toBeInstanceOf(PipelineError)
  return error as PipelineError
}

describe('durable write intents', () => {
  it('resumes upload and draft steps through their own receipts', async () => {
    const upload = vi.fn(() => 'asset-id')
    const send = vi.fn((): Receipt => {
      throw new Error('timeout')
    })
    const deliver = defineStage({
      name: 'deliver',
      effect: 'write',
      stepsOnly: true,
      async run(ctx) {
        const media = await ctx.step('upload', {
          input: 'file-digest',
          effect: 'write',
          operation: { id: 'cover-238', target: 'materials' }
        }, upload)
        return ctx.step('draft', {
          input: { media, text: 'approved' },
          effect: 'write',
          operation: {
            id,
            target: 'drafts',
            reconcile: () => ({ status: 'confirmed', receipt })
          }
        }, send)
      }
    })
    const flow = definePipeline({
      name: 'weekly',
      stages: [deliver]
    })
    const options = {
      runId: 'one',
      store: fileStore(folder)
    }
    const error = await failure(flow.run(options))
    expect(error.report?.events.at(-1)).toMatchObject({
      path: 'deliver/draft',
      operationId: id,
      status: 'blocked'
    })
    const result = await flow.run(options)
    expect(result.get(deliver)).toEqual(receipt)
    expect(result.report.events.map(e => e.status)).toEqual(['done', 'reused', 'reconciled'])
    expect(upload).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
  })

  it('rejects duplicate declared operations before running the first stage', async () => {
    const run = vi.fn(() => receipt)
    const operation = { id, target: 'wechat' }
    const flow = definePipeline({
      name: 'duplicate',
      stages: ['draft', 'publish'].map(name => defineStage({
        name,
        effect: 'write',
        operation,
        run
      }))
    })
    await expect(flow.run({
      store: fileStore(folder),
      runId: 'a'
    })).rejects.toThrow('duplicate-operation')
    expect(run).not.toHaveBeenCalled()
  })

  it('does not send when intent storage fails', async () => {
    const send = vi.fn(async () => receipt)
    const operations: Store = {
      ...fileStore(folder),
      async create() { throw new Error('full') }
    }
    await expect(pipeline(send).run({
      runId: 'a',
      store: memoryStore(),
      operations
    })).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })

  it('recovers a lost receipt across runs and refuses a changed article', async () => {
    const send = vi.fn(async () => receipt)
    const lookup = vi.fn(() => ({ status: 'confirmed', receipt }) as const)
    const store = fileStore(folder)
    const operations: Store = {
      ...store,
      async create(key, data) {
        if (key.endsWith('/receipt'))
          throw new Error('disk full')
        return store.create(key, data)
      }
    }
    const flow = pipeline(send, lookup)
    await expect(flow.run({ runId: 'a', store, operations })).rejects.toMatchObject({ code: 'receipt-unsaved' })
    const resumed = await flow.run({
      runId: 'b',
      store: fileStore(folder)
    })
    expect(resumed.report.events[0]?.status).toBe('reconciled')
    const replay = await flow.run({ runId: 'c', store })
    expect(replay.report.events[0]?.status).toBe('reused')
    await expect(pipeline(send, lookup, 'edited').run({ runId: 'a', store })).rejects.toMatchObject({ code: 'operation-input-conflict' })
    expect(send).toHaveBeenCalledOnce()
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('keeps a timed out draft pending through missing and conflicting search results', async () => {
    const send = vi.fn(async (): Promise<Receipt> => {
      throw new Error('timeout')
    })
    const store = fileStore(folder)
    const options = { store, runId: 'a' }
    await failure(pipeline(send).run(options))
    for (const status of ['unknown', 'conflict'] as const) {
      const error = await failure(pipeline(send, () => ({ status })).run(options))
      expect(error.code).toBe(`write-${status}`)
      expect(error.report?.status).toBe('blocked')
    }
    expect(send).toHaveBeenCalledOnce()
  })

  it('ties manual receipts to the actual intent', async () => {
    const send = vi.fn(async (): Promise<Receipt> => {
      throw new Error('lost response')
    })
    const store = fileStore(folder)
    const flow = pipeline(send)
    const error = await failure(flow.run({ store, runId: 'a' }))
    const options = { id, actor: 'editor', receipt }
    await expect(confirmOperation(store, { ...options, recovery: 'other' })).rejects.toThrow('confirmation-mismatch')
    await confirmOperation(store, { ...options, recovery: error.recovery! })
    const result = await flow.run({ store, runId: 'b' })
    expect(result.report.events[0]?.status).toBe('reused')
    expect(send).toHaveBeenCalledOnce()
  })

  it('requires both evidence of absence and a single-use retry decision', async () => {
    const send = vi.fn(async () => receipt)
    const flow = pipeline(send, () => ({ status: 'absent' }))
    const options = {
      store: fileStore(folder),
      runId: 'a'
    }
    const first = await failure(flow.run(options))
    const second = await failure(flow.run(options))
    expect(second.recovery).toEqual(first.recovery)
    expect(send).toHaveBeenCalledOnce()
    const retry = [first.recovery!]
    const next = await failure(flow.run({ ...options, retry }))
    expect(next.recovery).not.toEqual(first.recovery)
    await failure(flow.run({ ...options, retry }))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('allows only the owner to send during contention between independent runners', async () => {
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const send = vi.fn(async () => {
      entered.resolve()
      await gate.promise
      return receipt
    })
    const flow = pipeline(send)
    const first = flow.run({
      runId: 'one',
      store: fileStore(folder)
    })
    await entered.promise
    const second = await failure(flow.run({
      runId: 'two',
      store: fileStore(folder)
    }))
    gate.resolve()
    await first
    expect(second.code).toBe('write-unknown')
    expect(send).toHaveBeenCalledOnce()
  })
})
