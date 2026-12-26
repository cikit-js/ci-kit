import type { ReasoningEffort } from '@ci-kit/ai'
import type { LoadedRoundtable } from '../config'
import type { ArtifactRef, Statement } from '../prompt'
import type { Seat } from '../seat'
import type { EngineOptions, Usage } from './discussion-types'
import { buildUserPrompt, visibleStatements } from '../prompt'
import { spoken } from '../summary'
import { statementFromOutcome } from './discussion-statements'
import { ARTIFACT_THRESHOLD, MAX_IDLE_MS, POOL_POLL_MS, RETRY_BACKOFF_MS } from './discussion-types'
import { trimPool } from './pool'
import { turnFor, waitForOpening } from './turn'

export interface SeatLoopState {
  loaded: LoadedRoundtable
  options: EngineOptions
  pool: Statement[]
  counts: ReadonlyMap<string, { statementCount: number, requestCount?: number }>
  usage: Usage
  now: () => number
  sleep: (ms: number) => Promise<void>
  deadline: number
  effort: ReasoningEffort | undefined
  gate: Map<string, number>
  quiet: Set<string>
  waiting: Set<string>
  gone: Set<string>
  lastChanceUsed: Set<string>
  unfinished: Set<string>
  stalled: () => boolean
  land: (statement: Statement) => Promise<void> | void
  wakeMentioned: (statement: Statement) => void
  isStopped: () => boolean
  stop: (seat: string, error: string) => void
}

export async function runSeatLoop(seat: Seat, state: SeatLoopState, opening = false): Promise<void> {
  let idleSince: number | undefined
  let lastChance = false
  while (!state.isStopped()) {
    state.options.signal?.throwIfAborted()
    const remaining = state.deadline - state.now()
    if (remaining <= 0) {
      state.gone.add(seat.id)
      return
    }

    const floor = state.gate.get(seat.id)
    if (floor !== undefined && state.pool.length <= floor) {
      state.waiting.add(seat.id)
      const waitingSince = idleSince ?? Date.now()
      idleSince = waitingSince
      await state.sleep(state.options.pollMs ?? POOL_POLL_MS)
      state.options.signal?.throwIfAborted()
      if (state.pool.length <= floor) {
        const idleExit = Date.now() - waitingSince >= MAX_IDLE_MS
        if (state.stalled() || idleExit) {
          const owesFields = Object.keys(state.loaded.table.outputFields ?? {}).length > 0
          const pending = owesFields || state.unfinished.has(seat.id) || Boolean(state.options.proposal)
          if (pending && !state.lastChanceUsed.has(seat.id) && !state.quiet.has(seat.id)) {
            state.lastChanceUsed.add(seat.id)
            state.waiting.delete(seat.id)
            idleSince = undefined
            lastChance = true
            state.gate.delete(seat.id)
          }
          else {
            state.waiting.delete(seat.id)
            return
          }
        }
        else if (state.now() >= state.deadline) {
          state.waiting.delete(seat.id)
          return
        }
        else {
          continue
        }
      }
      else {
        state.waiting.delete(seat.id)
        idleSince = undefined
      }
    }
    else {
      idleSince = undefined
    }

    const snapshot = trimPool(state.pool, state.loaded.table.maxPoolTokens)
    const prompt = buildUserPrompt({
      topic: state.options.topic,
      brief: state.options.brief,
      context: state.options.context,
      visible: visibleStatements(snapshot.kept),
      dropped: snapshot.dropped,
      revisionNotes: (state.options.attempt ?? 1) === 1
        ? state.options.openingNotes ?? state.options.revisionNotes
        : state.options.revisionNotes,
      outputFields: state.loaded.table.outputFields,
      roomQuiet: lastChance
    })
    lastChance = false

    const { turn, policy, execute, controller } = turnFor(seat, state, opening, remaining)
    const initial = execute(prompt)
    let outcome = opening
      ? await waitForOpening(initial, Math.min(remaining, state.loaded.table.discussion!.opening!.timeoutMs), controller!)
      : await initial
    state.options.signal?.throwIfAborted()
    if (!opening && state.options.transportRetries === undefined && !outcome.ok && seat.seat.fallback === 'retry' && outcome.retryable && outcome.kind !== 'network' && state.now() < state.deadline) {
      await state.sleep(RETRY_BACKOFF_MS)
      state.options.signal?.throwIfAborted()
      if (state.now() < state.deadline && !state.isStopped()) {
        const prior = outcome
        outcome = await execute(prompt)
        state.options.signal?.throwIfAborted()
        outcome.requests = prior.requests === undefined || outcome.requests === undefined
          ? undefined
          : prior.requests + outcome.requests
        outcome.usageComplete = Boolean(prior.usageComplete && outcome.usageComplete)
        if (prior.usage) {
          outcome.usage = {
            input: prior.usage.input + (outcome.usage?.input ?? 0),
            output: prior.usage.output + (outcome.usage?.output ?? 0)
          }
        }
      }
    }

    if (outcome.usage) {
      state.usage.input += outcome.usage.input
      state.usage.output += outcome.usage.output
    }
    const statement = statementFromOutcome(seat, outcome)
    if (state.options.proposal && outcome.ok && statement.status === 'completed') {
      const reply = outcome.structured as { output?: Record<string, unknown> }
      statement.submission = reply.output
    }
    statement.requests = outcome.requests
    statement.usageComplete = outcome.usageComplete
    if (spoken(statement) && turn.statementCount + 1 >= (policy.maxStatements ?? Infinity)) {
      statement.finished = true
      statement.endReason = 'limit'
    }
    if (outcome.ok && state.options.writeArtifact && statement.content.length > ARTIFACT_THRESHOLD) {
      const relative = `artifacts/attempt-${state.options.attempt ?? 1}-${seat.id}-${state.pool.length + 1}.md`
      const bytes = await state.options.writeArtifact(relative, statement.content)
      const ref: ArtifactRef = { path: relative, bytes }
      statement.artifacts = [ref]
    }

    if (state.lastChanceUsed.has(seat.id))
      statement.lastChanceUsed = true
    if (outcome.ok && !statement.finished && (opening || turn.canFinish || !spoken(statement)))
      statement.waitForPeer = true
    // The abort decision must be in the same checkpoint as the triggering line.
    if (outcome.kind === 'budget') {
      state.stop(seat.id, 'budget-exhausted')
    }
    else if (opening && !spoken(statement)) {
      if (state.loaded.table.discussion?.opening?.fallback === 'abort')
        state.stop(seat.id, 'Opening failed')
    }
    else if (!outcome.ok && seat.seat.fallback === 'abort') {
      state.stop(seat.id, outcome.error ?? 'seat failed')
    }
    await state.land(statement)
    state.wakeMentioned(statement)
    if (!outcome.ok) {
      state.gone.add(seat.id)
      return
    }
    if (statement.finished) {
      state.quiet.add(seat.id)
      state.unfinished.delete(seat.id)
      return
    }
    const raw = statement.structured as { finished?: unknown } | undefined
    if (raw?.finished === false)
      state.unfinished.add(seat.id)
    if (opening) {
      state.gate.set(seat.id, state.pool.length)
      return
    }
    if (statement.waitForPeer)
      state.gate.set(seat.id, state.pool.length)
  }
}
