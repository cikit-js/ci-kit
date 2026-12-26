import type { RoundtableStatus, RoundtableTool, SeatCaller } from './engine'
import type { RoundtableRecord } from './record'

export interface RoundtableAi {
  provider?: string | import('@ci-kit/ai').TextProvider
  model?: string
  budget?: import('@ci-kit/ai').RequestBudget
  retries?: number
  timeoutMs?: number
}

export interface UsageDelta {
  requests?: number
  input?: number
  output?: number
  unknown: boolean
}

export interface ProposalContract {
  parameters: import('@ci-kit/ai').JsonSchema
  validate: (input: unknown) => boolean
}

export interface RoundtableOptions {
  proposal?: ProposalContract
  ai?: RoundtableAi
  onUsage?: (usage: UsageDelta) => void
  onEvent?: (event: import('./events').RoundtableEvent) => void
  /** Stable single-component directory name for an explicitly resumable meeting. */
  runId?: string
  /** Caller-owned version of tools, templates or externally injected models. */
  inputVersion?: string
  configDir: string
  topic?: string
  brief?: string
  context?: string | string[]
  outDir?: string
  env?: NodeJS.ProcessEnv
  tools?: Record<string, RoundtableTool>
  onProgress?: (line: string) => void
  onFailedReply?: (content: string) => void
  callText?: SeatCaller
  now?: () => number
}

export interface RoundtableResult {
  status: Exclude<RoundtableStatus, 'running'>
  recordPath: string
  runDir: string
  record: RoundtableRecord
  used: number
  summary: import('./summary').MeetingSummary
}
