import type { AiResult, JsonSchema, TextOptions } from './types'
import { z } from 'zod/v4'
import { AiError } from './errors'
import { text } from './text'

export type TypedTextOptions<S extends z.ZodObject> = Omit<TextOptions, 'schema' | 'terminalTool'> & {
  schema: S
  /** Opt in to a single correction after a completed, locally rejected answer. */
  repair?: boolean
}

type TypedResult<S extends z.ZodObject> = AiResult<string> & { structured: z.output<S> }

function accumulate(previous: AiResult<string> | AiError, current: AiResult<string> | AiError) {
  if (previous.usage) {
    current.usage = {
      input: previous.usage.input + (current.usage?.input ?? 0),
      output: previous.usage.output + (current.usage?.output ?? 0)
    }
  }
  const first = previous.metrics
  const next = current.metrics
  if (!first || !next)
    return
  for (const key of [
    'requests',
    'steps',
    'durationMs',
    'toolCalls'
  ] as const)
    next[key] += first[key]
  for (const key of ['cachedInput', 'reasoningOutput'] as const) {
    if (first[key] != null)
      next[key] = first[key] + (next[key] ?? 0)
  }
  next.usageComplete &&= first.usageComplete
}

/** Derive the wire schema and the local result type from the same Zod object. */
export async function typedText<S extends z.ZodObject>(options: TypedTextOptions<S>): Promise<TypedResult<S>> {
  const { schema, repair, ...settings } = options
  if (repair && settings.tools?.length)
    throw new AiError({ kind: 'config', message: 'Automatic repair cannot replay external tools' })

  let parameters: JsonSchema
  try {
    parameters = z.toJSONSchema(schema, { target: 'draft-07', io: 'input' }) as JsonSchema
  }
  catch {
    throw new AiError({ kind: 'config', message: 'Cannot represent the Zod input as JSON Schema' })
  }
  const request = { ...settings, retries: settings.retries ?? 0, schema: parameters }
  let previous: AiResult<string> | AiError | undefined
  for (;;) {
    let result: AiResult<string>
    try {
      result = await text(request)
    }
    catch (error) {
      if (!(error instanceof AiError))
        throw error
      if (previous)
        accumulate(previous, error)
      // The compatibility layer already rejected the wire format. Never
      // accept its raw reply, even if it looks like valid JSON.
      if (repair && !previous && error.kind === 'output' && error.rawReply !== undefined) {
        previous = error
        request.prompt += '\n\nPrevious submission failed the output contract.'
        continue
      }
      throw error
    }
    if (previous)
      accumulate(previous, result)
    const parsed = await schema.safeParseAsync(result.structured).catch(() => undefined)
    if (parsed?.success)
      return { ...result, structured: parsed.data }
    if (parsed && repair && !previous) {
      previous = result
      const issues = parsed.error.issues.slice(0, 6).map(({ path, code }) => ({ path, code }))
      request.prompt += `\n\nValidation issues from the previous submission: ${JSON.stringify(issues)}`
      continue
    }
    const error = new AiError({
      kind: 'output',
      provider: result.provider,
      model: result.model,
      message: 'Reply failed local Zod validation'
    })
    error.usage = result.usage
    error.metrics = result.metrics
    throw error
  }
}
