import { setTimeout as wait } from 'node:timers/promises'

export interface RequestOptions {
  timeoutMs?: number
  /** Only GET, HEAD and OPTIONS retry by default. Never replay a non-repeatable body. */
  retries?: number
  retryDelayMs?: number
}

export class HttpError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    readonly body: string
  ) {
    super(`HTTP ${status} ${url}`)
    this.name = 'HttpError'
  }
}

const MAX_TIMER_MS = 2_147_483_647
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_RETRIES = 2
const DEFAULT_RETRY_DELAY_MS = 800

/** The server may have committed the write before the connection failed. */
export class WriteUnknownError extends Error {
  constructor(readonly method: string, cause: unknown) {
    super(`Unknown outcome of ${method} request`, { cause })
    this.name = 'WriteUnknownError'
  }
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return true
    }
    return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(error.message)
  }
  return false
}

function isRead(method: string) {
  return ['GET', 'HEAD', 'OPTIONS'].includes(method)
}

export async function request(
  url: string,
  init: RequestInit = {},
  options: RequestOptions = {}
): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase()
  const read = isRead(method)
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = read ? DEFAULT_RETRIES : 0,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS
  } = options
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_TIMER_MS)
    throw new RangeError('Invalid HTTP timeout')
  if (!Number.isSafeInteger(retries) || retries < 0 || !Number.isFinite(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > MAX_TIMER_MS)
    throw new RangeError('Invalid HTTP retry options')
  if (retries && init.body instanceof ReadableStream)
    throw new TypeError('Cannot retry a streaming body')

  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    init.signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(url, {
        ...init,
        redirect: init.redirect ?? (read ? 'follow' : 'error'),
        signal: init.signal
          ? AbortSignal.any([deadline, init.signal])
          : deadline
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new HttpError(url, response.status, body.slice(0, 500))
      }
      return response
    }
    catch (error) {
      lastError = error
      if (init.signal?.aborted || attempt === retries || !isRetryable(error)) {
        if (!read && !(error instanceof HttpError))
          throw new WriteUnknownError(method, error)
        throw error
      }
      await wait(retryDelayMs
        ? Math.min(MAX_TIMER_MS, retryDelayMs * 2 ** attempt)
        : 0, undefined, { signal: init.signal ?? undefined })
    }
  }
  throw lastError
}

export async function requestJson<T>(
  url: string,
  init: RequestInit = {},
  options: RequestOptions = {}
): Promise<T> {
  return consume(await request(url, init, options), init, response => response.json() as Promise<T>)
}

async function consume<T>(response: Response, init: RequestInit, read: (response: Response) => Promise<T>): Promise<T> {
  try {
    return await read(response)
  }
  catch (error) {
    const method = (init.method ?? 'GET').toUpperCase()
    if (!isRead(method))
      throw new WriteUnknownError(method, error)
    throw error
  }
}

export async function requestBuffer(
  url: string,
  init: RequestInit = {},
  options: RequestOptions = {}
): Promise<Uint8Array> {
  return consume(await request(url, init, options), init, async response => new Uint8Array(await response.arrayBuffer()))
}
