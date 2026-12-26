import type { TextMeter } from './meter'
import type { TextProvider } from './providers'
import { APICallError, InvalidArgumentError, InvalidPromptError, InvalidResponseDataError, NoObjectGeneratedError, RetryError } from 'ai'
import { AiError, classifyStatus } from './errors'

// Never propagate SDK exception messages, request bodies or response headers to CI.
export function mapTextError(error: unknown, preset: TextProvider, meter: TextMeter): AiError {
  const cause = RetryError.isInstance(error)
    ? error.lastError
    : error
  const context = { provider: preset.id, model: preset.model }
  if (cause instanceof AiError)
    return Object.assign(cause, context)
  if (InvalidResponseDataError.isInstance(cause) && cause.data && typeof cause.data === 'object' && 'usage' in cause.data)
    meter.record(cause.data.usage, 0)
  if (InvalidArgumentError.isInstance(cause) || InvalidPromptError.isInstance(cause))
    return new AiError({ ...context, kind: 'config', message: 'Invalid model input' })

  if (APICallError.isInstance(cause)) {
    if (cause.cause instanceof AiError)
      return cause.cause
    const status = cause.statusCode
    if (status && status >= 400) {
      return new AiError({
        ...context,
        ...classifyStatus(status),
        status,
        message: 'Text rejected by the provider'
      })
    }
    if (cause.responseBody != null) {
      // A malformed envelope can fail provider validation before model middleware.
      try {
        meter.record(JSON.parse(cause.responseBody)?.usage, 0)
      }
      catch {}
      return new AiError({ ...context, kind: 'output', message: 'Invalid text response' })
    }
    return new AiError({
      ...context,
      kind: 'network',
      retryable: cause.isRetryable,
      message: 'Text request failed'
    })
  }
  if (cause instanceof Error && ['TimeoutError', 'AbortError'].includes(cause.name))
    return new AiError({ ...context, kind: 'network', message: 'Text request timed out' })
  return new AiError({
    ...context,
    kind: 'output',
    message: 'Invalid model output',
    rawReply: NoObjectGeneratedError.isInstance(cause)
      ? cause.text
      : undefined
  })
}
