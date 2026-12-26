import type { TextProvider } from './providers'
import type { AiResult, TextOptions } from './types'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText, hasToolCall, Output, stepCountIs, wrapLanguageModel } from 'ai'
import { AiError } from './errors'
import { TextMeter } from './meter'
import { resolveTextProvider } from './providers'
import { parseSchemaReply, REPLY_TOOL } from './schema-reply'
import { mapTextError } from './text-error'
import { inputSchema, prepareTools } from './text-tools'
import { apiKeyOf, trimSlash, validateRequestOptions } from './transport'

export async function text(options: TextOptions): Promise<AiResult<string>> {
  const env = options.env ?? process.env
  const preset = options.provider ?? resolveTextProvider(env)
  const provider = { ...preset, model: env.AI_TEXT_MODEL || preset.model }
  const meter = new TextMeter()
  try {
    return await generate(options, provider, env, meter)
  }
  catch (error) {
    throw Object.assign(mapTextError(error, provider, meter), meter.snapshot())
  }
}

async function generate(options: TextOptions, provider: TextProvider, env: NodeJS.ProcessEnv, meter: TextMeter): Promise<AiResult<string>> {
  const { id, model } = provider
  const plan = prepareTools(options, provider)
  const { tools, executions, end, named, native, maxSteps } = plan
  const apiKey = apiKeyOf(env, provider.apiKeyEnv, id)
  const timeout = options.timeoutMs ?? 60_000
  const maxRetries = options.retries ?? 2
  validateRequestOptions(options)
  if (options.maxTokens !== undefined && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0))
    throw new AiError({ kind: 'config', message: 'Invalid maxTokens' })
  if (options.temperature !== undefined && !Number.isFinite(options.temperature))
    throw new AiError({ kind: 'config', message: 'Invalid temperature' })

  function invalid(message: string, rawReply?: string, retryable = true): never {
    throw new AiError({
      kind: 'output',
      provider: id,
      model,
      message,
      rawReply,
      retryable
    })
  }

  // A single generateText invocation executes model steps and HTTP retries in order.
  let active: string | undefined
  let started = 0
  async function fail(status?: number) {
    const id = active
    active = undefined
    if (id) {
      await options.onRequest?.({
        id,
        type: 'failed',
        status,
        model,
        durationMs: Date.now() - started
      })
    }
  }
  const api = createOpenAICompatible({
    name: id,
    apiKey,
    baseURL: trimSlash(provider.baseUrl),
    supportsStructuredOutputs: native,
    transformRequestBody: body => ({ ...body, stream: false }),
    async fetch(url, init) {
      const deadline = AbortSignal.timeout(timeout)
      const signal = init?.signal
        ? AbortSignal.any([init.signal, deadline])
        : deadline
      const headers = Object.fromEntries(new Headers(init?.headers))
      meter.reserve(options.budget)
      if (options.onRequest) {
        const id = randomUUID()
        await options.onRequest({ type: 'started', id, model })
        started = Date.now()
        active = id
      }
      try {
        const response = await fetch(url, { ...init, headers, signal })
        if (!response.ok)
          await fail(response.status)
        return response
      }
      catch (error) {
        await fail()
        throw error
      }
    }
  })

  let submitted: ReturnType<typeof plan.inspect>
  const languageModel = wrapLanguageModel({
    model: api.chatModel(model),
    middleware: {
      async wrapGenerate({ doGenerate }) {
        const result = await Promise.resolve(doGenerate()).catch(async (error) => {
          await fail()
          throw error
        })
        const calls = result.content.filter(part => part.type === 'tool-call')
        meter.record(result.usage.raw, calls.length)
        if (active) {
          const id = active
          active = undefined
          const usage = result.usage.raw as { prompt_tokens?: number, completion_tokens?: number } | undefined
          await options.onRequest?.({
            id,
            type: 'completed',
            model,
            durationMs: Date.now() - started,
            finishReason: result.finishReason.raw,
            toolCalls: calls.length,
            input: usage?.prompt_tokens,
            output: usage?.completion_tokens
          })
        }
        const finish = result.finishReason.raw
        if (finish && finish !== 'stop' && !(calls.length && finish === 'tool_calls'))
          invalid('Text generation ended before a complete reply', undefined, finish === 'length')
        submitted = plan.inspect(calls, meter.stepCount)
        if (options.schema && !native && !calls.length) {
          const reply = result.content.filter(part => part.type === 'text').map(part => part.text).join('')
          invalid('Provider did not call the reply tool', reply)
        }
        return result
      }
    }
  })

  const result = await generateText({
    model: languageModel,
    system: options.system || undefined,
    prompt: options.schema && !native && !named
      ? `${options.prompt}\n\nUse the ${REPLY_TOOL} tool to submit your final reply.`
      : options.prompt,
    maxOutputTokens: options.maxTokens,
    temperature: options.temperature,
    providerOptions: options.reasoningEffort
      ? {
          openaiCompatible: { reasoningEffort: options.reasoningEffort }
        }
      : undefined,
    maxRetries,
    abortSignal: options.signal,
    tools,
    toolChoice: named
      ? { type: 'tool', toolName: REPLY_TOOL }
      : tools ? 'auto' : undefined,
    toolCallConcurrency: 1,
    stopWhen: end
      ? [
          stepCountIs(maxSteps),
          hasToolCall(end.name)
        ]
      : stepCountIs(maxSteps),
    output: native && options.schema
      ? Output.object({
          schema: inputSchema(options.schema)
        })
      : undefined
  })

  const last = result.steps.at(-1)!
  const common = {
    provider: id,
    model,
    finishReason: last.rawFinishReason,
    ...meter.snapshot(),
    ...(executions.length
      ? { toolCalls: executions }
      : {})
  }
  if (end && submitted !== undefined) {
    const closing = result.steps.flatMap(s => s.toolCalls).filter(t => t.toolName === end.name)
    if (closing.length !== 1 || last.toolCalls.length !== 1 || last.toolCalls[0]?.toolName !== end.name)
      invalid('Invalid terminal tool sequence')
    return {
      ...common,
      structured: submitted.structured,
      value: options.schema ? submitted.raw : last.text
    }
  }
  if (last.toolCalls.length)
    invalid('Tool sequence ended before a final reply')
  if (options.schema) {
    if (!native)
      invalid('Provider did not call the reply tool', last.text)
    const value = JSON.stringify(result.output)
    const structured = parseSchemaReply(value, options.schema)
    if (!structured)
      invalid('Invalid native schema response', last.text)
    return { ...common, value, structured }
  }
  const value = last.text.trim()
  if (!value)
    invalid('Empty text response from provider', undefined, false)
  return { ...common, value }
}
