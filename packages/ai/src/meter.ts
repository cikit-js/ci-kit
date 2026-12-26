import type { RequestBudget, SharedBudget, TextMetrics, TokenUsage } from './types'
import { AiError } from './errors'

export function createRequestBudget(limit: number): SharedBudget {
  return allocate(limit)
}

function allocate(limit: number, parent?: RequestBudget): SharedBudget {
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new AiError({ kind: 'config', message: 'Request limit must be a non-negative integer' })

  let remaining = limit
  const budget: SharedBudget = {
    child: cap => allocate(cap, budget),
    get remaining() { return Math.min(remaining, parent?.remaining ?? Infinity) },
    reserve() {
      if (remaining === 0 || (parent && !parent.reserve()))
        return false
      remaining--
      return true
    }
  }
  return budget
}

export class TextMeter {
  private readonly start = Date.now()
  private requests = 0
  private steps = 0
  private calls = 0
  private complete = 0
  private cached?: number
  private reasoning?: number
  private tokens?: TokenUsage

  get stepCount() {
    return this.steps
  }

  reserve(budget?: RequestBudget) {
    if (budget && !budget.reserve())
      throw new AiError({ kind: 'budget', message: 'Model request budget exhausted' })
    this.requests++
  }

  record(usage: unknown, toolCalls: number) {
    this.steps++
    this.calls += toolCalls
    if (!usage || typeof usage !== 'object')
      return
    const data = usage as {
      prompt_tokens?: number
      completion_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number }
      completion_tokens_details?: { reasoning_tokens?: number }
    }
    const input = data.prompt_tokens
    const output = data.completion_tokens
    if (typeof input === 'number' || typeof output === 'number') {
      this.tokens ??= { input: 0, output: 0 }
      if (typeof input === 'number')
        this.tokens.input += input
      if (typeof output === 'number')
        this.tokens.output += output
      if (typeof input === 'number' && typeof output === 'number')
        this.complete++
    }
    const cached = data.prompt_tokens_details?.cached_tokens
    const reasoning = data.completion_tokens_details?.reasoning_tokens
    if (typeof cached === 'number')
      this.cached = (this.cached ?? 0) + cached
    if (typeof reasoning === 'number')
      this.reasoning = (this.reasoning ?? 0) + reasoning
  }

  snapshot(): { usage?: TokenUsage, metrics: TextMetrics } {
    return {
      usage: this.tokens,
      metrics: {
        requests: this.requests,
        steps: this.steps,
        toolCalls: this.calls,
        usageComplete: this.requests === this.complete,
        durationMs: Date.now() - this.start,
        cachedInput: this.cached,
        reasoningOutput: this.reasoning
      }
    }
  }
}
