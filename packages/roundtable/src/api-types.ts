import type { RoundtableStatus, RoundtableTool, SeatCaller } from './engine'
import type { RoundtableRecord } from './record'

export interface RoundtableOptions {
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
