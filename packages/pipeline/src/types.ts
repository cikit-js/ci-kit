export type Effect = 'none' | 'read' | 'paid' | 'write'
export type Decision = 'run' | 'skip' | 'placeholder'
export type MaybePromise<T> = T | Promise<T>

export interface Store {
  /** Durable stores must implement create as an atomic insert-if-absent. */
  readonly durable: boolean
  read: (key: string) => Promise<string | undefined>
  create: (key: string, data: string) => Promise<boolean>
  put: (key: string, data: string) => Promise<void>
}

export type Verification<T>
  = | { status: 'confirmed', receipt: T }
    | { status: 'unknown' | 'conflict' | 'absent' }

export interface Operation<T> {
  /** Globally stable, opaque business identifier. Independent of runId. */
  id: string
  target: string
  /** Read only. A missing search result alone is not proof of absence. */
  // Method variance allows stages with different receipt types in the same plan.
  // eslint-disable-next-line ts/method-signature-style
  reconcile?(candidate: T | undefined): MaybePromise<Verification<T>>
}

export type PaidRecovery<T>
  = | { status: 'completed', value: T }
    | { status: 'resume', resume: (ctx: ExecutionContext) => MaybePromise<T> }
    | { status: 'unknown' }

export interface Unit<T = unknown> {
  /** Read-only lookup. Only resume may make new paid requests, after a fresh intent. */
  recover?: (scope: Pick<ExecutionContext, 'path' | 'runId' | 'profile'>) => MaybePromise<PaidRecovery<NoInfer<T>>>
  effect?: Effect
  version?: string
  input?: unknown
  cache?: boolean
  validate?: (value: unknown) => MaybePromise<boolean>
  /** Extra attempts for reads only. */
  retries?: number
  operation?: Operation<T>
}

export interface Stage<T = unknown> extends Unit<T> {
  name: string
  requires?: readonly Stage[]
  /** All paid calls and writes in the stage are individually managed by step(). */
  stepsOnly?: boolean
  simulated?: boolean
  /** Explicit preview-only write target for placeholder or simulated inputs. */
  previewTarget?: string
  run: (ctx: StageContext) => MaybePromise<T>
  placeholder?: (ctx: StageContext) => MaybePromise<NoInfer<T>>
}

export interface Usage {
  requests?: number
  input?: number
  output?: number
  unknown?: boolean
}

export interface ExecutionContext {
  readonly runId: string
  readonly profile: string
  readonly attempt: number
  readonly path: string
  readonly operationId?: string
  usage: (usage: Usage) => void
}

export interface StageContext extends ExecutionContext {
  get: <T>(stage: Stage<T>) => T
  step: <T>(name: string, options: Unit<NoInfer<T>>, run: (ctx: ExecutionContext) => MaybePromise<T>) => Promise<T>
}

export interface PipelineOptions {
  name: string
  stages: readonly Stage[]
  profiles?: Record<string, Record<string, Decision>>
}

export interface RunOptions {
  runId: string
  profile?: string
  store: Store
  /** Defaults to store. Must be durable for any active write stage. */
  operations?: Store
  /** Single-use recovery tokens from a previous error report. */
  retry?: readonly string[]
  now?: () => number
}

export interface PlanEntry {
  name: string
  decision: Decision
  effect: Effect
  requires: string[]
  preview: boolean
  target?: string
}

export interface Event {
  path: string
  effect: Effect
  status: 'running' | 'done' | 'skipped' | 'reused' | 'reconciled' | 'failed' | 'blocked'
  durationMs: number
  attempts: number
  usage: Usage
  reason?: string
  operationId?: string
  recovery?: string
}

export interface Report {
  name: string
  runId: string
  profile: string
  attempt: number
  status: 'running' | 'done' | 'failed' | 'blocked'
  plan: PlanEntry[]
  events: Event[]
  usage: Usage
  durationMs: number
}

export interface RunResult {
  report: Report
  get: <T>(stage: Stage<T>) => T
}
