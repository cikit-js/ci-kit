import type { compareSnapshots, Snapshot } from './snapshot'

export type Awaitable<T> = T | Promise<T>

export interface Rule {
  id: string
  version: string
  scope: 'block' | 'related' | 'document'
  kinds?: readonly string[]
  ordered?: boolean
  /** Treat every source as input when reliable per-block mapping is unavailable. */
  allSources?: boolean
}

export interface Item {
  target: string
  rule: string
}

export interface References {
  blocks?: readonly string[]
  sources?: readonly string[]
}

export interface Task extends Item {
  reviewerVersion: string | null
  version: string
  inputs: References
  reason: 'new' | 'input' | 'version' | 'open' | 'missing'
}

export interface Finding {
  key?: string
  severity: string
  reason: string
  suggestion?: string
}

export interface Resolution {
  id: string
  status: 'resolved' | 'dismissed' | 'open'
  reason: string
}

export interface Check extends Item {
  result: unknown
  evidence: unknown
  dependencies?: References
  issues?: readonly Finding[]
  updates?: readonly Resolution[]
}

export interface Coverage extends Task {
  check: Check
  round: number
  fingerprint: string
  reviewer: string
  issueIds: string[]
}

export interface ReviewIssue extends Item, Finding {
  id: string
  firstSeen: number
  lastSeen: number
  status: Resolution['status']
  history: (Omit<Resolution, 'id'> & { round: number, reviewer: string, fingerprint: string })[]
}

export interface ReviewPlan {
  diff: ReturnType<typeof compareSnapshots>
  requested: Task[]
  affected: Task[]
  reused: Coverage[]
}

export interface Usage {
  requests: number
  input: number
  output: number
  unknown: boolean
}

export interface Batch {
  snapshot: Snapshot
  previous?: Snapshot
  round: number
  tasks: readonly Task[]
  readOnly: readonly string[]
  open: readonly ReviewIssue[]
}

export interface Meter {
  (usage: Partial<Usage>): void
  /** Persist the opaque request id before sending an AI request. */
  started?: (id: string) => Promise<void>
  completed?: (id: string) => void
}

export interface Reviewer {
  id: string
  version: string
  rules: readonly Rule[]
  batchSize?: number
  run: (batch: Batch, usage: Meter) => Awaitable<readonly Check[]>
}

export interface ReviewData extends ReviewPlan {
  snapshot: Snapshot
  round: number
  checked: Coverage[]
  unchecked: Task[]
  issues: ReviewIssue[]
  rulesHash: string
  usage: Usage
}

export interface Decision {
  status: 'passed' | 'rejected' | 'revise' | 'research'
  details?: unknown
}

export interface Policy {
  version: string
  decide: (data: ReviewData) => Awaitable<Decision>
  recheck?: (issue: ReviewIssue) => boolean
}

export interface Receipt {
  reviewId: string
  snapshotHash: string
  sourcesHash: string
  rulesHash: string
  policyHash: string
  approvedAt: string
}

export interface Report extends ReviewData {
  status: Decision['status'] | 'incomplete' | 'failed'
  budgetExhausted?: boolean
  policyHash: string
  details?: unknown
  receipt?: Receipt
}

export interface Session {
  task: <T>(id: string, work: (usage: Meter) => Promise<T>) => Promise<{ value: T, usage: Usage }>
}

export interface Execution {
  /** Cache a pure project decision separately from paid operations. */
  memo?: <T>(name: string, input: unknown, work: () => Promise<T>) => Promise<T>
  run: <T>(name: string, input: unknown, work: (session: Session) => Promise<T>) => Promise<T>
}

export interface RunOptions {
  snapshot: Snapshot
  previous?: Report
  round?: number
  execution?: Execution
  budget?: { readonly remaining: number }
}
