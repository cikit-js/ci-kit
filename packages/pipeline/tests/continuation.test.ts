import { expect, it, vi } from 'vitest'
import { definePipeline, defineStage, memoryStore } from '../src'

it('checks matching inputs before invoking a paid continuation and meters only new work', async () => {
  const start = vi.fn(async (): Promise<string> => {
    throw new Error('interrupted')
  })
  const check = vi.fn()
  const options = {
    runId: 'same',
    store: memoryStore()
  }
  function flow(input: string) {
    const stage = defineStage({
      name: 'meeting',
      effect: 'paid',
      input,
      run: start,
      recover(scope) {
        check(scope)
        return {
          status: 'resume',
          resume(ctx) {
            ctx.usage({ requests: 1 })
            return 'done'
          }
        }
      }
    })
    return definePipeline({
      name: 'content',
      stages: [stage]
    })
  }
  await expect(flow('a').run(options)).rejects.toThrow('paid-unknown')
  await expect(flow('b').run(options)).rejects.toThrow('paid-unknown')
  expect(check).not.toHaveBeenCalled()
  const result = await flow('a').run(options)
  expect(result.report.usage).toEqual({ requests: 1 })
  expect((await flow('a').run(options)).report.usage).toEqual({})
  expect(start).toHaveBeenCalledOnce()
  expect(check).toHaveBeenCalledOnce()
})
