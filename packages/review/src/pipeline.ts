import type { ExecutionContext, PaidRecovery, StageContext, Store } from '@ci-kit/pipeline'
import type { Awaitable, Execution, Meter, Session, Usage } from './types'
import { PaidInterruption } from '@ci-kit/pipeline'
import { BudgetExceeded, emptyUsage, InvalidConfiguration, meter, ReviewFailure } from './execution'
import { digest, immutable, requireValid } from './snapshot'

interface Pending {
  id: string
  usage: Usage
  attempt: number
  requestIds: string[]
  invalidOutput?: boolean
}

interface Journal<T> {
  input: string
  pending: Pending[]
  completed: { id: string, value: unknown, usage: Usage }[]
  report?: ReviewFailure['report']
  result?: T
}

export interface PipelineExecutionOptions {
  store: Store
  /** Optional exact name for a single review.run() call. */
  name?: string
  /** Use separate namespaces when sharing storage across pipelines. */
  namespace?: string
  /** Read-only confirmation from the caller. Never assume a timeout is safe. */
  confirmRetry?: (pending: Readonly<Pending> & { path: string, runId: string }) => Awaitable<boolean>
}

function encode<T>(journal: Journal<T>) {
  return JSON.stringify({
    journal,
    checksum: digest(journal)
  })
}

function decode<T>(raw: string, input: string): Journal<T> {
  const { journal, checksum } = JSON.parse(raw)
  requireValid(journal?.input === input && digest(journal) === checksum, 'Invalid review journal')
  return journal
}

export function pipelineExecution(ctx: StageContext, options: PipelineExecutionOptions): Execution {
  const { store, namespace = 'review' } = options
  return {
    memo: (name, input, work) => ctx.step(name, {
      input: [namespace, input]
    }, work),
    run<T>(name: string, input: unknown, work: (session: Session) => Promise<T>) {
      const step = options.name ?? name
      const fingerprint = digest([
        namespace,
        ctx.runId,
        ctx.profile,
        ctx.path,
        step,
        input
      ])
      const key = `review/${fingerprint}`

      async function execute(scope: ExecutionContext, journal: Journal<T>) {
        // Serialize writes, not model calls. A rejected write blocks future submissions.
        let queue = Promise.resolve()
        let preflight: 'budget-exhausted' | 'invalid-config' | undefined
        function save() {
          const serialized = encode(journal)
          queue = queue.then(() => store.put(key, serialized))
          return queue
        }

        async function task<V>(id: string, perform: (usage: Meter) => Promise<V>) {
          const cached = journal.completed.find(entry => entry.id === id)
          if (cached)
            return immutable({ value: cached.value as V, usage: cached.usage })
          const previous = journal.pending.find(entry => entry.id === id)
          const usage = previous?.usage ?? emptyUsage()
          const pending: Pending = {
            id,
            usage,
            attempt: scope.attempt,
            requestIds: previous?.requestIds ?? []
          }
          requireValid(previous?.attempt !== scope.attempt, 'Duplicate pending task')
          journal.pending = journal.pending.filter(entry => entry.id !== id)
          journal.pending.push(pending)
          await save()
          const started = new Set<string>()
          let received = 0
          const initialRequests = usage.requests
          try {
            const track = meter(usage, scope.usage)
            track.started = async (id) => {
              started.add(id)
              pending.requestIds.push(id)
              await save()
            }
            track.completed = (id) => {
              if (started.delete(id))
                received++
            }
            const value = immutable(await perform(track))
            journal.completed.push({ id, value, usage })
            journal.pending = journal.pending.filter(entry => entry.id !== id)
            await save()
            return immutable({ value, usage })
          }
          catch (error) {
            if (!started.size && received && received === usage.requests - initialRequests) {
              pending.invalidOutput = true
            }
            else if (!started.size && !received && usage.requests === initialRequests
              && (error instanceof BudgetExceeded || error instanceof InvalidConfiguration)) {
              preflight = error instanceof BudgetExceeded
                ? 'budget-exhausted'
                : 'invalid-config'
              // Preserve previously charged attempts when a confirmed retry
              // cannot even start. The prior approval was for one attempt only.
              if (previous) {
                journal.pending = journal.pending.map(item => item === pending
                  ? previous
                  : item)
              }
              else {
                journal.pending = journal.pending.filter(entry => entry.id !== id)
              }
            }
            await save()
            throw error
          }
        }

        try {
          const result = immutable(await work({ task }))
          requireValid(!journal.pending.length, 'Unresolved pending tasks')
          delete journal.report
          journal.result = result
          await save()
          return result
        }
        catch (error) {
          if (error instanceof ReviewFailure) {
            journal.report = error.report
            await save()
          }
          await queue
          // An unresolved sibling always outranks a local preflight failure.
          if (journal.pending.length && journal.pending.every(item => item.invalidOutput))
            throw new PaidInterruption('paid-invalid')
          if (!journal.pending.length && preflight)
            throw new PaidInterruption(preflight)
          throw error
        }
      }

      async function recover(): Promise<PaidRecovery<T>> {
        const raw = await store.read(key)
        if (raw === undefined)
          return { status: 'unknown' }
        const journal = decode<T>(raw, fingerprint)
        if (Object.hasOwn(journal, 'result'))
          return { status: 'completed', value: journal.result! }
        for (const pending of journal.pending) {
          const info = immutable({ ...pending, runId: ctx.runId, path: `${ctx.path}/${step}` })
          if (await options.confirmRetry?.(info) !== true)
            return { status: 'unknown' }
        }
        return {
          status: 'resume',
          resume: scope => execute(scope, journal)
        }
      }

      return ctx.step<T>(step, {
        effect: 'paid',
        input: fingerprint,
        recover
      }, async (scope) => {
        const journal: Journal<T> = { input: fingerprint, pending: [], completed: [] }
        requireValid(await store.create(key, encode(journal)), 'Review journal already exists')
        return execute(scope, journal)
      })
    }
  }
}
