export interface AgentUsage {
  requests?: number
  input?: number
  output?: number
  cachedInput?: number
  reasoningOutput?: number
  unknown: boolean
}

export interface AgentEvent {
  type: 'started' | 'completed' | 'tool' | 'failed'
  tool?: 'command' | 'mcp' | 'search' | 'other'
  failed?: boolean
}

export interface AgentTask {
  cwd: string
  instruction: string
  /** Require task-specific evidence before a report is accepted. */
  accept?: (message: string, report: Readonly<AgentReport>) => boolean
  sandbox: 'read-only'
  timeoutMs?: number
  signal?: AbortSignal
  onUsage?: (delta: AgentUsage) => void
  onEvent?: (event: AgentEvent) => void
}

export interface AgentReport {
  engine: string
  version: string
  model: string
  durationMs: number
  exitCode: number | null
  completed: boolean
  toolCalls: number
  failedTools: number
  usage: AgentUsage
}
export type AgentFailure = 'config' | 'engine' | 'timeout' | 'cancelled' | 'protocol' | 'failed' | 'unknown' | 'output' | 'budget'
export class AgentError extends Error {
  constructor(readonly kind: AgentFailure, readonly report?: AgentReport) {
    super(`Agent task stopped (${kind})`)
    this.name = 'AgentError'
  }
}

export interface AgentAdapter {
  run: (task: AgentTask, schema?: Record<string, unknown>) => Promise<{ message: string, report: AgentReport }>
}

export interface AgentOutput<T> {
  schema: Record<string, unknown>
  parse: (value: unknown) => T
}

export interface Agent {
  run: (<T>(task: AgentTask & { output: AgentOutput<T> }) => Promise<{ value: T, report: AgentReport }>) & ((task: AgentTask & { output?: never }) => Promise<{ value: string, report: AgentReport }>)
}

export function createAgent({ adapter }: { adapter: AgentAdapter }): Agent {
  return {
    async run<T = string>({ output, ...task }: AgentTask & { output?: AgentOutput<T> }) {
      const timeoutMs = task.timeoutMs ?? 180000
      if (task.sandbox !== 'read-only' || typeof task.instruction !== 'string' || !task.instruction.trim()
        || typeof task.cwd !== 'string' || !task.cwd.trim()
        || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
        throw new AgentError('config')
      }
      if (task.signal?.aborted)
        throw new AgentError('cancelled')
      let result: Awaited<ReturnType<AgentAdapter['run']>>
      try {
        result = await adapter.run({ ...task, timeoutMs }, output?.schema)
      }
      catch (error) {
        if (error instanceof AgentError && error.report)
          task.onUsage?.(error.report.usage)
        throw error
      }
      const { message, report } = result
      task.onUsage?.(report.usage)
      if (report.exitCode !== 0 || !report.completed)
        throw new AgentError('unknown', report)
      try {
        const value = output
          ? output.parse(JSON.parse(message))
          : message
        if (!message.trim() || value === undefined || (task.accept && await task.accept(message, report) !== true))
          throw new Error('Empty response')
        return { value: value as T, report }
      }
      catch {
        throw new AgentError('output', report)
      }
    }
  }
}
