import type { RoundtableResult } from './api-types'
import type { LoadedRoundtable } from './config'
import type { Statement } from './prompt'
import type { AttemptState, RunState } from './record'
import { join } from 'node:path'
import { meetingClient, settleTurn } from './client'
import { RoundtableConfigError } from './config'
import { discuss, outputFrom } from './engine'
import { judgeAttempt, rejectionNotes } from './judgment'
import { buildRecord, renderRecordMarkdown, writeJson, writeText } from './record'
import { summaryOf } from './summary'

export interface RunnerContext {
  events: ReturnType<typeof import('./events').eventBuffer>
  loaded: LoadedRoundtable
  state: RunState
  runDir: string
  options: import('./api-types').RoundtableOptions
  persist: () => Promise<void>
  writeArtifact: (relativePath: string, content: string) => Promise<number>
  startedAt: number
  now: () => number
  stamp: () => string
}
export async function writeOutputs(context: RunnerContext): Promise<RoundtableResult> {
  const { loaded, state, runDir } = context
  if (!state.completedEvent && state.startedAtMs !== undefined)
    state.durationMs = Math.max(0, context.now() - state.startedAtMs)
  const record = buildRecord(state, loaded.table.title)
  const summary = summaryOf(record, state, loaded)
  if (!state.completedEvent) {
    state.completedEvent = true
    context.events.emit({
      type: 'meeting.completed',
      status: summary.status,
      reason: summary.reason,
      metrics: summary.metrics
    })
  }
  const recordPath = join(runDir, 'record.json')
  await context.persist()
  await writeJson(recordPath, record)
  await writeText(join(runDir, 'record.md'), renderRecordMarkdown(record, loaded.byId))
  return {
    status: record.status,
    recordPath,
    runDir,
    record,
    summary,
    used: countCalls(state)
  }
}

function countCalls(state: RunState): number {
  return state.attempts.reduce((sum, attempt) => sum + attempt.statements.length, 0)
}

/**
 * Run attempts until the meeting passes, aborts, or runs out of attempts.
 *
 * `state` is mutated in place and persisted after every landed statement, which
 * is what makes a crash resumable: the pool on disk is the pool on the table.
 */
export async function runLoop(context: RunnerContext, resumeFrom?: { pool: Statement[], startedAt: number }): Promise<RoundtableResult> {
  const { loaded, state, options } = context
  const table = loaded.table

  for (;;) {
    const attemptNumber = state.attempt
    const attemptStarted = resumeFrom?.startedAt ?? context.now()
    // Keep the exact deadline internally while public records retain second precision.
    const startedAtIso = new Date(attemptStarted).toISOString()

    state.status = 'running'
    state.startedAt = state.startedAt || startedAtIso
    // A resumed attempt keeps its original clock, so the remaining time is what
    // is left, not a fresh `durationMs`.
    const attempt: AttemptState = {
      attempt: attemptNumber,
      startedAt: startedAtIso,
      statements: resumeFrom?.pool ?? []
    }
    state.attempts = state.attempts.filter(item => item.attempt !== attemptNumber)
    state.attempts.push(attempt)
    state.pool = attempt.statements

    // A fresh round carries the previous round's reasons; a resumed round reuses
    // what it was opened with, so the seats that speak after the crash still know
    // why the table met again.
    const notes = rejectionNotes(loaded, state.attempts.find(item => item.attempt === attemptNumber - 1))
    if (resumeFrom) {
      state.notes = state.notes ?? []
    }
    else {
      state.notes = notes
    }
    if (!resumeFrom)
      state.reason = undefined
    context.events.emit({
      type: resumeFrom ? 'meeting.resumed' : 'meeting.started',
      fingerprint: state.fingerprint,
      remainingMs: resumeFrom
        ? Math.max(0, attemptStarted + table.durationMs - context.now())
        : table.durationMs
    })
    await context.persist()

    options.onProgress?.(`roundtable: 第 ${attemptNumber} 轮讨论开始`)

    let abortedBy: string | undefined
    try {
      const result = await discuss({
        loaded,
        topic: state.topic,
        brief: state.brief,
        context: state.context,
        env: options.env,
        priorPool: resumeFrom?.pool?.length
          ? [...resumeFrom.pool]
          : undefined,
        revisionNotes: state.notes?.length ? state.notes : undefined,
        startedAt: attemptStarted,
        attempt: attemptNumber,
        callText: meetingClient(context),
        proposal: options.proposal,
        transportRetries: options.ai?.retries,
        tools: options.tools,
        now: context.now,
        writeArtifact: context.writeArtifact,
        checkpoint(statement, abort) {
          attempt.statements.push(statement)
          context.events.statement(statement)
          settleTurn(context, statement)
          if (abort) {
            state.reason = abort.error === 'budget-exhausted'
              ? 'budget-exhausted'
              : 'seat-failed'
            attempt.aborted = true
          }
        },
        persist: context.persist,
        events: {
          onSeat: context.events.emit,
          onStatement: (statement) => {
            let line = `  ${statement.name} · ${statement.status}`
            if (statement.status === 'failed' && statement.error) {
              line += ` (${statement.error.replace(/[\r\n]+/g, ' ').trim()})`
            }
            options.onProgress?.(line)
            if (statement.status === 'failed') {
              options.onFailedReply?.(statement.content)
            }
          }
        }
      })
      state.output = outputFrom(attempt.statements, table.outputFields, table.outputStrategy)
      state.reason = result.reason
      abortedBy = result.abortedBy?.seat
      if (result.abortedBy) {
        state.error = `席位 ${result.abortedBy.seat} 失败并要求中止：${result.abortedBy.error}`
      }
    }
    catch (error) {
      if (error instanceof RoundtableConfigError || state.pending?.length) {
        throw error
      }
      state.status = 'failed'
      state.error = error instanceof Error
        ? error.message
        : String(error)
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    attempt.finishedAt = context.stamp()
    attempt.verdict = judgeAttempt(loaded, attempt.statements)
    attempt.aborted = abortedBy !== undefined
    if (attempt.aborted)
      attempt.verdict.passed = false
    await context.persist()

    resumeFrom = undefined

    if (attempt.aborted) {
      state.status = 'aborted'
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    if (attempt.verdict.passed) {
      state.status = 'passed'
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    // No statement and no vote from anyone: discussing further cannot change
    // that, so the meeting is over rather than retried `maxAttempts` times.
    const spoke = attempt.statements.some(statement => statement.status === 'completed')
    if (!spoke) {
      state.status = 'rejected'
      state.error = '没有任何席位完成发言'
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    if (attemptNumber >= table.maxAttempts) {
      state.status = 'rejected'
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    if (table.onVeto === 'abort') {
      state.status = 'aborted'
      state.error = '规则要求被否决即中止（onVeto: abort）'
      state.finishedAt = context.stamp()
      return writeOutputs(context)
    }

    // `re-propose` and `revise` both open another discussion; the difference is
    // which veto reasons it may carry in, recorded in the attempt history.
    state.attempt = attemptNumber + 1
    options.onProgress?.(`roundtable: 第 ${attemptNumber} 轮未通过，进入第 ${attemptNumber + 1} 轮`)
  }
}
