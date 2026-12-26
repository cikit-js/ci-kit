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
  return Response.json({
    choices: [
      {
        message: { content },
        finish_reason: 'stop'
      }
    ],
    usage: tokens
  })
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
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = responses.shift()
    if (!response)
      throw new Error('Unexpected request')
    requests.push({
      url,
      ...JSON.parse(String(init.body))
    })
    return response
  })
  return requests
}
