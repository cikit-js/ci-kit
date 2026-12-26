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

export interface RoundtableOptions {
  ai?: RoundtableAi
  onUsage?: (usage: UsageDelta) => void
  onEvent?: (event: import('./events').RoundtableEvent) => void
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
