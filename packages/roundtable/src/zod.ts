import type { JsonSchema } from '@ci-kit/ai'
import type { ProposalContract, RoundtableOptions, RoundtableResult } from './api-types'
import type { ResumeOptions } from './runner'
import { RoundtableConfigError } from './config'
import { inspectRoundtable } from './recovery'
import { resumeRoundtable, runRoundtable } from './runner'

/** Zod 4 object interface. The caller supplies the schema and its validator. */
interface ObjectSchema<T> {
  toJSONSchema: (options: { target: 'draft-07', io: 'input' }) => unknown
  safeParse: (value: unknown) => { success: true, data: T } | { success: false }
}

type TypedOptions<T, O> = Omit<O, 'proposal'> & { schema: ObjectSchema<T> }

function contract<T>(schema: ObjectSchema<T>): ProposalContract {
  const parameters = schema.toJSONSchema({ target: 'draft-07', io: 'input' }) as JsonSchema
  if (parameters.type !== 'object' || !parameters.properties)
    throw new RoundtableConfigError('Expected an object proposal')
  return {
    parameters,
    validate: value => schema.safeParse(value).success
  }
}

function decode<T>(result: RoundtableResult['summary'], schema: ObjectSchema<T>) {
  if (result.submission === undefined)
    return undefined
  const parsed = schema.safeParse(result.submission)
  if (!parsed.success)
    throw new RoundtableConfigError('Invalid saved proposal')
  return parsed.data
}

export async function runTypedRoundtable<T>({ schema, ...options }: TypedOptions<T, RoundtableOptions>) {
  const result = await runRoundtable({
    ...options,
    proposal: contract(schema)
  })
  return {
    ...result,
    output: decode(result.summary, schema)
  }
}

export async function resumeTypedRoundtable<T>({ schema, ...options }: TypedOptions<T, ResumeOptions>) {
  const result = await resumeRoundtable({
    ...options,
    proposal: contract(schema)
  })
  return {
    ...result,
    output: decode(result.summary, schema)
  }
}

export async function inspectTypedRoundtable<T>({ schema, ...options }: TypedOptions<T, ResumeOptions>) {
  const result = await inspectRoundtable({
    ...options,
    proposal: contract(schema)
  })
  if (result.status !== 'completed')
    return result
  return {
    ...result,
    output: decode(result.summary, schema)
  }
}
