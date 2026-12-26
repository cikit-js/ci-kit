import type { ToolSet } from 'ai'
import type { TextProvider } from './providers'
import type { JsonSchema, TextOptions, ToolCall, ToolExecution, ToolSpec } from './types'
import { jsonSchema, tool } from 'ai'
import { AiError } from './errors'
import { parseSchemaReply, REPLY_TOOL } from './schema-reply'

export function inputSchema(schema: JsonSchema) {
  // The public contract accepts readonly JSON Schema arrays.
  return jsonSchema<Record<string, unknown>>(schema as Parameters<typeof jsonSchema>[0])
}

export function prepareTools(options: TextOptions, provider: TextProvider) {
  const specs = options.tools ?? []
  const native = options.schemaMode === 'native'
  const limit = options.maxToolCalls ?? 8
  const chars = options.maxToolResultChars ?? 12_000
  const maxSteps = options.maxSteps ?? limit + 1
  function config(message: string): never {
    throw new AiError({
      kind: 'config',
      provider: provider.id,
      model: provider.model,
      message
    })
  }
  if (native && (!options.schema || !provider.structuredOutputModels?.includes(provider.model)))
    config('Native structured output requires a schema and a verified model')
  if (options.schema && options.terminalTool)
    config('Terminal tool conflicts with another reply mode or tool name')
  if (specs.length && provider.toolResultModels && !provider.toolResultModels.includes(provider.model))
    config('Tool results are not verified for this model')
  if (specs.length && !options.executeTool)
    config('Tool calling requires an executeTool handler')
  if (!Number.isSafeInteger(limit) || limit < 1)
    config('maxToolCalls must be a positive integer')
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1)
    config('maxSteps must be a positive integer')
  if (!Number.isSafeInteger(chars) || chars < 100)
    config('maxToolResultChars must be an integer of at least 100')

  const end: ToolSpec | undefined = options.schema && !native
    ? { name: REPLY_TOOL, description: 'Submit the final reply for this turn.', parameters: options.schema }
    : options.terminalTool
  if ((specs.length || end) && !provider.supportsTools)
    config(`Provider ${provider.id} does not support tool calling`)

  const executions: ToolExecution[] = []
  const tools: ToolSet = Object.create(null)
  const byName = new Map<string, ToolSpec>()
  for (const spec of end
    ? [...specs, end]
    : specs) {
    if (!spec.name || byName.has(spec.name) || Object.hasOwn(Object.prototype, spec.name))
      config(`Invalid or conflicting tool name: ${spec.name}`)
    byName.set(spec.name, spec)
    const definition = {
      description: spec.description,
      inputSchema: inputSchema(spec.parameters)
    }
    tools[spec.name] = spec === end
      ? tool(definition)
      : tool({
          ...definition,
          execute: (args, { toolCallId }) => execute({ id: toolCallId, name: spec.name, arguments: args })
        })
  }

  async function execute(call: ToolCall) {
    const start = Date.now()
    let content: string
    let result: unknown
    let error: string | undefined
    try {
      result = await options.executeTool!(call)
    }
    catch (cause) {
      error = cause instanceof Error && cause.message
        ? cause.message
        : 'Tool execution failed'
    }
    try {
      content = JSON.stringify(error
        ? { error }
        : result ?? null)
      if (content === undefined)
        throw new TypeError('Missing JSON value')
    }
    catch {
      error = 'Tool result was not serializable'
      content = JSON.stringify({ error })
    }
    executions.push({
      ...call,
      ...(error
        ? { error }
        : { result }),
      durationMs: Date.now() - start
    })
    return content.length > chars
      ? `${content.slice(0, chars)}\n[tool result truncated]`
      : content
  }

  // The SDK can start all executions before onStepEnd. Validate the entire
  // assistant turn in model middleware before any user callback is reachable.
  function inspect(calls: { toolCallId: string, toolName: string, input: string }[], step: number) {
    function fail(message: string, rawReply?: string, retryable = true): never {
      throw new AiError({
        kind: 'output',
        provider: provider.id,
        model: provider.model,
        message,
        rawReply,
        retryable
      })
    }
    const closing = calls.find(call => call.toolName === end?.name)
    if (new Set(calls.map(call => call.toolCallId)).size !== calls.length)
      fail('Duplicate tool call id')
    if (closing && calls.length !== 1)
      fail('A terminal tool must be the only call in its step')
    if (!closing && calls.length) {
      if (executions.length + calls.length > limit)
        fail(`Tool call limit exceeded (${limit})`, undefined, false)
      if (step >= maxSteps)
        fail(`Model step limit reached (${maxSteps})`, undefined, false)
    }
    if (closing && end) {
      const structured = parseSchemaReply(closing.input, end.parameters)
      if (!structured)
        fail('Invalid terminal tool arguments', closing.input)
      return { structured, raw: closing.input }
    }
    for (const call of calls) {
      const spec = byName.get(call.toolName)
      if (!spec || !parseSchemaReply(call.input, spec.parameters))
        fail('Unknown tool or invalid arguments')
    }
  }

  const named = Boolean(end && options.schema && !specs.length && provider.namedToolModels?.includes(provider.model))
  return {
    tools: byName.size ? tools : undefined,
    executions,
    inspect,
    end,
    named,
    maxSteps,
    native
  }
}
