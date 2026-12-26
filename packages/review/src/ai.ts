import type { AiResult, TextOptions } from '@ci-kit/ai'
import type { Reviser, RevisionContext } from './revision'
import type { Batch, Check, Meter, Reviewer, Task } from './types'
import { isAiError } from '@ci-kit/ai'
import { typedText } from '@ci-kit/ai/zod'
import { z } from 'zod/v4'
import { BudgetExceeded, InvalidConfiguration } from './execution'
import { validatePlan } from './revision'
import { immutable, requireValid } from './snapshot'

interface Model {
  ai: Omit<TextOptions, 'prompt' | 'system' | 'schema' | 'terminalTool' | 'tools' | 'executeTool'>
  system: string
  repair?: boolean
}

type Answer = Omit<Check, 'rule' | 'target'>

export interface AiReviewerOptions extends Model, Omit<Reviewer, 'run'> {
  input: (batch: Batch, keys: Readonly<Record<string, Task>>) => string
  schema: (task: Task, batch: Batch) => z.ZodType<Answer>
}

export interface AiReviserOptions<T> extends Model {
  input: (context: RevisionContext, keys: Readonly<Record<string, string>>) => string
  schemaFor: (target: string, context: RevisionContext) => z.ZodType<T>
}

function account(result: Pick<AiResult<string>, 'usage' | 'metrics'>, record: Meter) {
  record({
    requests: result.metrics?.requests ?? 0,
    input: result.usage?.input ?? 0,
    output: result.usage?.output ?? 0,
    unknown: !result.metrics?.usageComplete
  })
}

async function submit<S extends z.ZodObject>(model: Model, prompt: string, schema: S, record: Meter) {
  try {
    const response = await typedText({
      ...model.ai,
      async onRequest(event) {
        if (event.type === 'started')
          await record.started?.(event.id)
        if (event.type === 'completed')
          record.completed?.(event.id)
        await model.ai.onRequest?.(event)
      },
      tools: undefined,
      executeTool: undefined,
      prompt,
      system: model.system,
      repair: model.repair,
      schema
    })
    account(response, record)
    return response.structured
  }
  catch (error) {
    if (isAiError(error)) {
      if (error.metrics || error.kind !== 'config')
        account(error, record)
      if (error.kind === 'config' && !error.metrics?.requests)
        throw new InvalidConfiguration('Invalid model configuration', { cause: error })
      if (error.kind === 'budget')
        throw new BudgetExceeded('Model budget exhausted', { cause: error })
    }
    throw error
  }
}

function fields<T, V>(items: readonly T[], schema: (value: T) => z.ZodType<V>, input: (keys: Readonly<Record<string, T>>) => string) {
  try {
    const keys = immutable(Object.fromEntries(items.map((item, index) => [`k${index}`, item])) as Record<string, T>)
    const shape: Record<string, z.ZodType<V>> = {}
    for (const [key, item] of Object.entries(keys))
      shape[key] = schema(item)
    return {
      keys,
      schema: z.strictObject(shape),
      prompt: input(keys)
    }
  }
  catch (error) {
    throw new InvalidConfiguration('Invalid review input or schema', { cause: error })
  }
}

export function aiReviewer(options: AiReviewerOptions): Reviewer {
  const { id, version, batchSize, rules } = options
  return {
    id,
    version,
    rules,
    batchSize,
    async run(batch, record) {
      const { keys, schema, prompt } = fields(batch.tasks, task => options.schema(task, batch), keys => options.input(batch, keys))
      const output = await submit(options, prompt, z.strictObject({ checks: schema }), record)
      return Object.entries(keys).map(([key, task]) => {
        const answer = output.checks[key]
        requireValid(answer && !('target' in answer) && !('rule' in answer), 'Invalid check identity')
        return { ...answer, target: task.target, rule: task.rule }
      })
    }
  }
}

export function aiReviser<T>(options: AiReviserOptions<T>): Reviser<Readonly<Record<string, T>>> {
  return async (context, record) => {
    validatePlan(context.plan, context.snapshot, context.review)
    const { keys, schema, prompt } = fields(context.plan.targets, target => options.schemaFor(target, context), keys => options.input(context, keys))
    const output = await submit(options, prompt, z.strictObject({ changes: schema }), record)
    return immutable(Object.fromEntries(Object.entries(keys).map(([key, id]) => {
      requireValid(Object.hasOwn(output.changes, key), 'Missing change')
      return [id, output.changes[key]]
    })))
  }
}
