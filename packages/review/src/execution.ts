import type { Execution, Meter, Usage } from './types'
import { immutable, requireValid } from './snapshot'

export function emptyUsage(): Usage {
  return {
    requests: 0,
    input: 0,
    output: 0,
    unknown: false
  }
}

export function meter(total: Usage, forward?: Meter): Meter {
  const record: Meter = (usage) => {
    for (const field of ['requests', 'input', 'output'] as const) {
      const value = usage[field] ?? 0
      requireValid(Number.isSafeInteger(value) && value >= 0, 'Invalid usage')
      total[field] += value
    }
    total.unknown ||= Boolean(usage.unknown)
    forward?.(usage)
  }
  record.started = forward?.started
  record.completed = forward?.completed
  return record
}

export const local: Execution = {
  run: (_, __, work) => work({
    async task(_, perform) {
      const usage = emptyUsage()
      const value = await perform(meter(usage))
      return immutable({ value, usage })
    }
  })
}

export class BudgetExceeded extends Error {}
export class InvalidConfiguration extends Error {}

export class ReviewFailure extends Error {
  constructor(readonly report: import('./types').Report, cause?: unknown) {
    super(`Review ${report.status}`, { cause })
  }
}
