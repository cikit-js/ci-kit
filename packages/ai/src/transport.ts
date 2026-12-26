import { HttpError, WriteUnknownError } from '@ci-kit/http'
import { AiError, classifyStatus } from './errors'

export interface ImageItem {
  b64_json?: string
  url?: string
  error?: { code?: string, message?: string }
}

export interface ImageResponse {
  data?: ImageItem[]
}

export function apiKeyOf(env: NodeJS.ProcessEnv, keyEnv: string, provider?: string): string {
  const key = env[keyEnv]?.trim()
  if (!key) {
    throw new AiError({
      kind: 'config',
      provider,
      message: `Missing ${keyEnv}; set it in the environment or .env store`
    })
  }
  return key
}

export function trimSlash(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

export function wrapError(error: unknown, provider: { id: string, model: string }, context: string): AiError {
  if (error instanceof AiError)
    return error
  if (error instanceof WriteUnknownError) {
    return new AiError({
      kind: 'network',
      provider: provider.id,
      model: provider.model,
      retryable: false,
      message: `${context} outcome unknown`,
      cause: error
    })
  }
  if (error instanceof HttpError) {
    const { kind, retryable } = classifyStatus(error.status)
    return new AiError({
      kind,
      provider: provider.id,
      model: provider.model,
      status: error.status,
      retryable,
      message: `${context} rejected by the provider`,
      cause: error
    })
  }
  if (error instanceof Error) {
    const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError'
    return new AiError({
      kind: 'network',
      provider: provider.id,
      model: provider.model,
      retryable: !timedOut,
      message: timedOut
        ? `${context} timed out`
        : `${context} request failed: ${error.message}`,
      cause: error
    })
  }
  return new AiError({
    kind: 'network',
    provider: provider.id,
    model: provider.model,
    message: `${context} failed`,
    cause: error
  })
}
