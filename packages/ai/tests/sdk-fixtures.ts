import { vi } from 'vitest'

export const env = { AI_TEXT_PROVIDER: 'minimax-cn', AI_API_KEY: 'local-key' }
export const options = { env, prompt: 'Check the port', retries: 0 }
export const schema = {
  type: 'object',
  properties: {
    port: { type: 'integer' }
  },
  required: ['port'],
  additionalProperties: false
} as const
export const tools = [
  { name: 'read', parameters: schema }
]
export const answer = '{"port":4517}'
export const usage = { prompt_tokens: 21, completion_tokens: 4 }

export function reply(content: string, tokens: typeof usage | null = usage) {
  return chat(content, 'stop', tokens ?? undefined)
}

export function calls(...entries: [name: string, args?: string][]) {
  return toolResponse('tool_calls', ...entries)
}

export function toolResponse(finish: string, ...entries: [name: string, args?: string][]) {
  const toolCalls = entries.map(([name, args = answer], i) => ({
    id: `call-${i}`,
    type: 'function',
    function: { name, arguments: args }
  }))
  return Response.json({
    choices: [
      {
        message: { content: null, tool_calls: toolCalls },
        finish_reason: finish
      }
    ],
    usage
  })
}

export function mock(...responses: Response[]) {
  const requests: Record<string, unknown>[] = []
  mockFetch(({ url, body }) => {
    const response = responses.shift()
    if (!response)
      throw new Error('Unexpected request')
    requests.push({ url, ...body })
    return response
  })
  return requests
}

export const ENV = {
  AI_API_KEY: 'test-key',
  AI_IMAGE_API_KEY: 'test-image-key'
}

interface Call {
  url: string
  body: Record<string, unknown>
  headers: Record<string, string>
  signal?: AbortSignal | null
}

export function mockFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      body: init?.body
        ? JSON.parse(String(init.body))
        : {},
      headers: (init?.headers ?? {}) as Record<string, string>,
      signal: init?.signal
    }
    calls.push(call)
    return handler(call)
  })
  return calls
}

export function chat(content: string, finishReason = 'stop', usage?: { prompt_tokens: number, completion_tokens: number }) {
  return Response.json({
    choices: [
      {
        message: { content },
        finish_reason: finishReason
      }
    ],
    usage
  })
}
