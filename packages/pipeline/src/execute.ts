import type { startReport } from './report'
import type { Event, ExecutionContext, MaybePromise, RunOptions, Unit } from './types'
import { randomUUID } from 'node:crypto'
import { writeOnce } from './operations'
import { addUsage } from './report'
import { ConfirmedFailure, hash, pack, PaidInterruption, PipelineError, seal, snapshot, unseal } from './values'

interface Checkpoint {
  fingerprint: string
  state: 'done' | 'pending' | 'steps' | 'rejected'
  interruption?: PaidInterruption['code']
  token?: string
  value?: unknown[]
}

interface Work {
  path: string
  unit: Unit
  dependencies?: unknown
  stepsOnly?: boolean
  preview?: boolean
  execute: (ctx: ExecutionContext, enterSteps: () => Promise<void>) => MaybePromise<unknown>
}

export function executor(options: RunOptions, journal: Awaited<ReturnType<typeof startReport>>) {
  const { report, save, begin, now } = journal
  const { store, operations = store, retry = [] } = options
  const { name, runId, profile, attempt } = report

  return async function perform(work: Work) {
    const { path, unit, dependencies } = work
    const effect = unit.effect ?? 'none'
    const event = begin(path, effect)
    if (unit.operation)
      event.operationId = unit.operation.id
    const start = now()
    const key = `checkpoints/${hash([name, runId, profile, path])}`
    const reusable = unit.cache !== false && (dependencies !== undefined || unit.input !== undefined)
    const paid = effect === 'paid' && !work.stepsOnly
    let pending: Checkpoint | undefined
    let enteredSteps = false
    let continuation: Work['execute'] | undefined

    async function valid(value: unknown) {
      return !unit.validate || await unit.validate(snapshot(value))
    }

    async function enterSteps() {
      // Once the stage delegates, its steps own the individual paid intents.
      if (pending)
        await store.put(key, seal({ state: 'steps', fingerprint: pending.fingerprint }))
      pending = undefined
      enteredSteps = true
    }

    async function invoke() {
      const ctx: ExecutionContext = {
        runId,
        profile,
        attempt,
        path,
        operationId: unit.operation?.id,
        usage(usage) {
          addUsage(event.usage, usage)
          addUsage(report.usage, usage)
        }
      }
      for (;;) {
        event.attempts++
        if (effect !== 'none')
          await save()
        try {
          return await (continuation ?? work.execute)(ctx, enterSteps)
        }
        catch (error) {
          if (error instanceof PipelineError || enteredSteps || event.attempts > (unit.retries ?? 0))
            throw error
        }
      }
    }

    async function resume(checkpoint: Checkpoint | undefined, fingerprint: string) {
      if (checkpoint?.state === 'pending' && checkpoint.token) {
        const blocked = new PipelineError(checkpoint.interruption === 'paid-invalid'
          ? 'paid-invalid'
          : 'paid-unknown', path, checkpoint.token)
        if (unit.recover) {
          if (fingerprint !== checkpoint.fingerprint)
            throw blocked
          const result = await Promise.resolve().then(() => unit.recover!({ runId, profile, path })).catch(() => undefined)
          if (result?.status === 'completed') {
            const value = snapshot(result.value)
            if (!await valid(value))
              throw blocked
            await store.put(key, seal({
              state: 'done',
              fingerprint,
              token: checkpoint.token,
              value: pack(value)
            }))
            event.status = 'reconciled'
            return value
          }
          if (result?.status === 'resume')
            continuation = result.resume
          else
            throw blocked
        }
        else if (!retry.includes(checkpoint.token)) {
          throw blocked
        }
      }
      if (checkpoint?.state === 'done' && reusable && checkpoint.fingerprint === fingerprint) {
        const value = checkpoint.value![0]
        if (await valid(value)) {
          event.status = 'reused'
          return value
        }
        const token = hash([key, checkpoint])
        if (paid && !retry.includes(token))
          throw new PipelineError('paid-invalid', path, token)
      }

      if (paid) {
        const marker: Checkpoint = {
          state: 'pending',
          fingerprint,
          token: randomUUID()
        }
        await store.put(key, seal(marker))
        pending = marker
      }
      const value = snapshot(await invoke())
      if (!await valid(value))
        throw new PipelineError('invalid-output', path)
      if (reusable || pending) {
        await store.put(key, seal({
          state: 'done',
          fingerprint,
          ...(pending && { token: pending.token }),
          value: pack(value)
        }))
      }
      pending = undefined
      event.status = 'done'
      return value
    }

    try {
      await save()
      const fingerprint = hash([
        unit.version ?? '1',
        effect,
        Boolean(work.preview),
        pack(unit.input),
        pack(dependencies)
      ])
      if (unit.operation)
        return await writeOnce(operations, unit.operation, fingerprint, event, retry, invoke, valid)
      // A write container always re-enters its children to consult their receipts.
      if (effect === 'write') {
        const value = snapshot(await invoke())
        if (!await valid(value))
          throw new PipelineError('invalid-output', path)
        event.status = 'done'
        return value
      }
      const raw = await store.read(key)
      let checkpoint: Checkpoint | undefined
      if (raw !== undefined) {
        try {
          checkpoint = unseal<Checkpoint>(raw)
        }
        catch {
          const token = hash([key, raw])
          if (paid && !retry.includes(token))
            throw new PipelineError('paid-corrupt', path, token)
        }
      }
      // A known preflight stop has no outstanding requests. A corrected input
      // can start independently, while identical inputs recover successful work.
      if (checkpoint?.fingerprint !== fingerprint && (checkpoint?.interruption === 'budget-exhausted' || checkpoint?.interruption === 'invalid-config'))
        checkpoint = undefined
      return await resume(checkpoint, fingerprint)
    }
    catch (error) {
      let failure = error instanceof PipelineError
        ? error
        : new PipelineError('execution-failed', path)
      if (pending && unit.recover && error instanceof PaidInterruption) {
        // Keep the recovery hook in control. Never cache a partial result as done.
        await store.put(key, seal({ ...pending, interruption: error.code }))
        failure = new PipelineError(error.code, path, error.code === 'paid-invalid'
          ? pending.token
          : undefined)
      }
      else if (pending && error instanceof ConfirmedFailure) {
        await store.put(key, seal({ state: 'rejected', fingerprint: pending.fingerprint }))
        failure = new PipelineError('paid-rejected', path)
      }
      else if (pending) {
        failure = new PipelineError('paid-unknown', path, pending.token)
      }
      if (failure.path === path && (failure.code === 'paid-unknown' || failure.code === 'paid-corrupt')) {
        event.usage.unknown = true
        report.usage.unknown = true
      }
      recordFailure(event, failure)
      throw failure
    }
    finally {
      event.durationMs = now() - start
      await save()
    }
  }
}

function recordFailure(event: Event, failure: PipelineError) {
  event.status = failure.recovery || failure.code.includes('conflict')
    ? 'blocked'
    : 'failed'
  event.reason = failure.code
  if (failure.path === event.path)
    event.recovery = failure.recovery
}
