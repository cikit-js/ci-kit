import type { NextAction, ResearchPlan, Reviser, RevisionContext } from './revision'
import type { Snapshot } from './snapshot'
import type { Awaitable, Execution, Meter, Report, RunOptions, Usage } from './types'
import { BudgetExceeded, emptyUsage, local, meter } from './execution'
import { validatePlan, verifyRevision } from './revision'
import { createSnapshot, digest, immutable, requireValid } from './snapshot'

export interface Limits {
  maxReviews: number
  maxRevisions: number
  maxResearch: number
  /** Stop before the next action when measured input + output reaches this soft limit. */
  maxTokens?: number
}

export interface Round {
  review: Report
  plan?: NextAction
  diff?: ReturnType<typeof verifyRevision>
  usage?: Usage
}

export interface PlanContext {
  snapshot: Snapshot
  review: Report
  history: readonly Round[]
  remaining: Limits
}

export interface LoopOptions<T> {
  snapshot: Snapshot
  previous?: Report
  review: { run: (input: RunOptions) => Promise<Report> }
  limits: Limits
  /** Bump when plan, authorization, prompts, schemas or callbacks change. */
  version: string
  plan: (context: PlanContext) => Awaitable<NextAction>
  revise?: Reviser<T>
  apply?: (context: RevisionContext & { candidate: T }) => Awaitable<Snapshot>
  research?: (context: RevisionContext<ResearchPlan>, usage: Meter) => Awaitable<Snapshot>
  execution?: Execution
  budget?: { readonly remaining: number }
}

type StopReason = 'passed' | 'rejected' | 'review-limit' | 'revision-limit' | 'research-limit'
  | 'manual-required' | 'stopped' | 'budget-exhausted' | 'no-progress' | 'cycle-detected' | 'failed' | 'incomplete'

function state(snapshot: Snapshot, report: Report) {
  return digest([
    snapshot.hash,
    snapshot.sourcesHash,
    report.policyHash,
    report.rulesHash,
    report.issues.filter(issue => issue.status === 'open').map(issue => issue.id).sort()
  ])
}

export async function reviewLoop<T>(options: LoopOptions<T>) {
  const { limits, version, execution = local } = options
  requireValid(typeof version === 'string' && version.trim(), 'Missing loop version')
  for (const value of [limits.maxReviews, limits.maxRevisions, limits.maxResearch])
    requireValid(Number.isSafeInteger(value) && value >= 0, 'Invalid loop limits')
  if (limits.maxTokens !== undefined)
    requireValid(Number.isSafeInteger(limits.maxTokens) && limits.maxTokens >= 0, 'Invalid token limit')
  const usage = emptyUsage()
  const tokenBalance = () => Math.max(0, (limits.maxTokens ?? Infinity) - usage.input - usage.output)
  const history: Round[] = []
  const counts = {
    reviews: 0,
    revisions: 0,
    patches: 0,
    rewrites: 0,
    researches: 0
  }
  const seen = new Set<string>()
  let snapshot = createSnapshot(options.snapshot)
  let previous = options.previous
  let last: Report | undefined
  let priorState: string | undefined
  let round = previous?.round ?? 0

  function finish(reason: StopReason) {
    return immutable({
      reason,
      snapshot,
      history,
      counts,
      usage,
      ...last && { last },
      verified: last?.status === 'passed' && Boolean(last.receipt) && last.snapshot.hash === snapshot.hash && last.snapshot.sourcesHash === snapshot.sourcesHash
    })
  }

  while (counts.reviews < limits.maxReviews) {
    if (!tokenBalance() || (options.budget?.remaining === 0 && !options.execution))
      return finish('budget-exhausted')
    const review = await options.review.run({
      snapshot,
      previous,
      round: ++round,
      execution: options.execution,
      budget: options.budget
    })
    meter(usage)(review.usage)
    last = review
    const record: Round = { review }
    history.push(record)
    if (review.status === 'failed' || review.status === 'incomplete')
      return finish(review.budgetExhausted ? 'budget-exhausted' : review.status)
    counts.reviews++
    if (review.status === 'passed' || review.status === 'rejected')
      return finish(review.status)
    const current = state(snapshot, review)
    if (seen.has(current)) {
      return finish(current === priorState
        ? 'no-progress'
        : 'cycle-detected')
    }
    seen.add(current)
    priorState = current
    const remaining = {
      maxReviews: limits.maxReviews - counts.reviews,
      maxRevisions: limits.maxRevisions - counts.revisions,
      maxResearch: limits.maxResearch - counts.researches,
      ...limits.maxTokens !== undefined && {
        maxTokens: tokenBalance()
      }
    }
    const context = immutable({
      snapshot,
      review,
      remaining,
      history: history.slice(0, -1)
    })
    const choose = async () => {
      const action = immutable(await options.plan(context))
      validatePlan(action, snapshot, review)
      return action
    }
    const identity = digest([version, context])
    const plan = immutable(execution.memo
      ? await execution.memo(`plan-${round}`, identity, choose)
      : await choose())
    validatePlan(plan, snapshot, review)
    record.plan = plan
    if (plan.action === 'stop' || plan.action === 'manual') {
      return finish(plan.action === 'stop'
        ? 'stopped'
        : 'manual-required')
    }
    if (!tokenBalance() || (options.budget?.remaining === 0 && !options.execution))
      return finish('budget-exhausted')
    if (!remaining.maxReviews)
      return finish('review-limit')
    if (plan.action === 'research'
      ? !remaining.maxResearch
      : !remaining.maxRevisions) {
      return finish(plan.action === 'research'
        ? 'research-limit'
        : 'revision-limit')
    }
    if (plan.action === 'research'
      ? !options.research
      : !options.revise || !options.apply) {
      throw new Error('Missing action callback')
    }

    const index = plan.action === 'research'
      ? counts.researches
      : plan.action === 'patch'
        ? counts.patches
        : counts.rewrites
    const spent = emptyUsage()
    const perform = async (recordUsage: Meter) => {
      if (options.budget?.remaining === 0)
        throw new BudgetExceeded('Request budget exhausted')
      const track = meter(spent, recordUsage)
      let candidate: Snapshot
      if (plan.action === 'research') {
        candidate = await options.research!({ snapshot, review, plan }, track)
      }
      else {
        const input = { snapshot, review, plan }
        const changes = await options.revise!(Object.freeze(input), track)
        candidate = await options.apply!({ ...input, candidate: changes })
      }
      const after = createSnapshot(candidate)
      verifyRevision({ before: snapshot, after, plan })
      return after
    }
    const name = `${plan.action}-${index + 1}`
    let after: Snapshot
    try {
      const outcome = await execution.run(name, digest([identity, plan]), session => session.task('candidate', perform))
      after = createSnapshot(outcome.value)
      record.usage = outcome.usage
      meter(usage)(outcome.usage)
    }
    catch (error) {
      if (!(error instanceof BudgetExceeded))
        throw error
      meter(usage)(spent)
      return finish('budget-exhausted')
    }
    record.diff = verifyRevision({ before: snapshot, after, plan })
    if (plan.action === 'research')
      counts.researches++
    if (after.hash === snapshot.hash && after.sourcesHash === snapshot.sourcesHash)
      return finish('no-progress')
    if (plan.action !== 'research') {
      counts.revisions++
      if (plan.action === 'patch')
        counts.patches++
      else
        counts.rewrites++
    }
    previous = plan.action === 'rewrite'
      ? undefined
      : review
    snapshot = after
  }
  return finish('review-limit')
}
