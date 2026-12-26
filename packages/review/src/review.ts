import type { Batch, Coverage, Policy, Receipt, Report, Reviewer, ReviewIssue, ReviewPlan, RunOptions, Session, Task } from './types'
import { bindCoverage, reconcile, validateBatch } from './checks'
import { BudgetExceeded, emptyUsage, local, meter, ReviewFailure } from './execution'
import { indexSnapshot, key, planIndexed } from './plan'
import { createSnapshot, digest, immutable, nonempty, requireValid, unique } from './snapshot'

interface ReviewOptions {
  reviewers: readonly Reviewer[]
  policy?: Policy
  concurrency?: number
}

function groups(plan: ReviewPlan, reviewers: readonly Reviewer[], previous?: Report) {
  const byRule = Map.groupBy(plan.requested, task => task.rule)
  const batches: { reviewer: Reviewer, tasks: Task[], open: ReviewIssue[] }[] = []
  for (const reviewer of reviewers) {
    const tasks = reviewer.rules.flatMap(rule => byRule.get(rule.id) ?? [])
    const size = reviewer.batchSize ?? (tasks.length || 1)
    requireValid(Number.isSafeInteger(size) && size > 0, 'Invalid batch size')
    for (let index = 0; index < tasks.length; index += size) {
      batches.push({
        reviewer,
        open: [],
        tasks: tasks.slice(index, index + size)
      })
    }
  }
  if (previous) {
    const openByTask = new Map<string, ReviewIssue[]>()
    for (const batch of batches) {
      for (const task of batch.tasks)
        openByTask.set(key(task), batch.open)
    }
    for (const issue of previous.issues) {
      if (issue.status === 'open')
        openByTask.get(key(issue))?.push(issue)
    }
  }
  return batches
}

export function definePolicy(policy: Policy) {
  requireValid(nonempty(policy.version), 'Missing policy version')
  return policy
}

export function defineReview(options: ReviewOptions) {
  const { concurrency = 1 } = options
  requireValid(Number.isSafeInteger(concurrency) && concurrency > 0, 'Invalid concurrency')
  const reviewers = options.reviewers.map(reviewer => ({
    ...reviewer,
    rules: immutable(reviewer.rules)
  }))
  unique(reviewers.map(reviewer => reviewer.id))
  const rules = reviewers.flatMap(reviewer => reviewer.rules)
  unique(rules.map(rule => rule.id))
  const byRule = new Map(rules.map(rule => [rule.id, rule]))
  const versions = new Map<string, string>()
  for (const reviewer of reviewers) {
    requireValid(nonempty(reviewer.version), 'Missing reviewer version')
    for (const rule of reviewer.rules)
      versions.set(rule.id, digest([reviewer.id, reviewer.version]))
  }
  const policy = options.policy && definePolicy({ ...options.policy })
  const rulesHash = digest([
    rules,
    [...versions]
  ])
  const policyHash = digest(policy?.version ?? null)

  async function run(input: RunOptions): Promise<Report> {
    const snapshot = createSnapshot(input.snapshot)
    const previous = input.previous && immutable(input.previous)
    const round = input.round ?? (previous?.round ?? 0) + 1
    requireValid(Number.isSafeInteger(round) && round > (previous?.round ?? 0), 'Invalid round')
    const index = indexSnapshot(snapshot)
    const plan = planIndexed(index, {
      previous,
      rules,
      reviewers: versions,
      recheck: policy?.recheck
    })
    const batches = groups(plan, reviewers, previous)
    const identity = [
      snapshot.hash,
      snapshot.sourcesHash,
      round,
      rulesHash,
      policyHash,
      previous ?? null,
      batches.map(batch => batch.tasks)
    ]

    async function execute(session: Session): Promise<Report> {
      const usage = emptyUsage()
      const results = new Map<string, Coverage>()
      let cursor = 0
      let failure: unknown
      let stopped = false
      async function worker() {
        while (!stopped && cursor < batches.length) {
          const { reviewer, tasks, open } = batches[cursor++]
          const taskByKey = new Map(tasks.map(task => [
            key(task),
            task
          ]))
          const targets = new Set(tasks.map(task => task.target))
          const batch: Batch = immutable({
            snapshot,
            ...previous && { previous: previous.snapshot },
            round,
            tasks,
            readOnly: snapshot.blocks.map(block => block.id).filter(id => !targets.has(id)),
            open
          })
          const spent = emptyUsage()
          try {
            const outcome = await session.task(digest([reviewer.id, tasks]), async (record) => {
              if (input.budget?.remaining === 0)
                throw new BudgetExceeded('Request budget exhausted')
              const checks = validateBatch(batch, await reviewer.run(batch, meter(spent, record)))
              requireValid(checks.length === tasks.length, 'Missing coverage')
              return checks
            })
            meter(usage)(outcome.usage)
            for (const check of validateBatch(batch, outcome.value)) {
              const id = key(check)
              results.set(id, {
                ...taskByKey.get(id)!,
                reviewer: reviewer.id,
                round,
                fingerprint: '',
                check,
                issueIds: []
              })
            }
          }
          catch (error) {
            meter(usage)(spent)
            if (!stopped)
              failure = error
            stopped = true
          }
        }
      }
      await Promise.all(Array.from({
        length: Math.min(concurrency, batches.length)
      }, worker))
      const checked = plan.requested.flatMap(task => results.get(key(task)) ?? [])
      bindCoverage(index, byRule, checked, plan.reused)
      const unchecked = plan.requested.filter(task => !results.has(key(task)))
      const base = {
        ...plan,
        snapshot,
        round,
        checked,
        unchecked,
        issues: previous?.issues ?? [],
        rulesHash,
        policyHash,
        usage
      }
      const incomplete = (!stopped && !checked.length && !plan.reused.length) || (failure instanceof Error && failure.message === 'Missing coverage')
      if (stopped || unchecked.length || incomplete) {
        throw new ReviewFailure(immutable({
          ...base,
          ...failure instanceof BudgetExceeded && { budgetExhausted: true },
          status: incomplete ? 'incomplete' : 'failed'
        }), failure)
      }
      try {
        const data = immutable({
          ...base,
          issues: reconcile(previous, checked)
        })
        if (!policy)
          return immutable({ ...data, status: 'incomplete' })
        const decision = await policy.decide(data)
        requireValid([
          'passed',
          'rejected',
          'revise',
          'research'
        ].includes(decision.status), 'Invalid decision')
        const report: Report = {
          ...data,
          status: decision.status,
          ...decision.details !== undefined && { details: decision.details }
        }
        if (report.status === 'passed') {
          report.receipt = {
            reviewId: digest(report),
            snapshotHash: snapshot.hash,
            sourcesHash: snapshot.sourcesHash,
            rulesHash,
            policyHash,
            approvedAt: new Date().toISOString()
          }
        }
        return immutable(report)
      }
      catch (error) {
        throw new ReviewFailure(immutable({ ...base, status: 'failed' }), error)
      }
    }
    try {
      return await (input.execution ?? local).run(`review-${round}`, digest(identity), async (session) => {
        const report = await execute(session)
        if (report.status === 'incomplete')
          throw new ReviewFailure(report)
        return report
      })
    }
    catch (error) {
      if (error instanceof ReviewFailure && !input.execution)
        return error.report
      throw error
    }
  }

  return { run, rulesHash, policyHash }
}

export function verifyReview(receipt: Receipt, trusted: Report, snapshot: RunOptions['snapshot'], config: { rulesHash: string, policyHash: string }) {
  const { receipt: stored, ...record } = trusted
  const current = createSnapshot(snapshot)
  return Boolean(stored && trusted.status === 'passed' && !trusted.unchecked.length
    && digest(stored) === digest(receipt) && receipt.reviewId === digest(record)
    && receipt.snapshotHash === current.hash && receipt.sourcesHash === current.sourcesHash
    && receipt.rulesHash === config.rulesHash && receipt.policyHash === config.policyHash)
}
