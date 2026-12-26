import type { Snapshot } from './snapshot'
import type { Awaitable, Meter, Report } from './types'
import { compareSnapshots, createSnapshot, digest, DOCUMENT, nonempty, requireValid, unique } from './snapshot'

export interface RevisionPlan {
  action: 'patch' | 'rewrite'
  targets: readonly string[]
  issues: readonly string[]
  reason: string
}

export interface ResearchPlan {
  action: 'research'
  sources: readonly string[]
  reason: string
}

export type NextAction = RevisionPlan | ResearchPlan | { action: 'manual', reason: string } | { action: 'stop', reason: string }

export interface RevisionContext<P = RevisionPlan> {
  snapshot: Snapshot
  review: Report
  plan: P
}

export type Reviser<T> = (context: RevisionContext, usage: Meter) => Awaitable<T>

export function validatePlan(plan: NextAction, snapshot: Snapshot, review?: Report) {
  requireValid(nonempty(plan.reason), 'Missing plan reason')
  if (plan.action === 'stop' || plan.action === 'manual')
    return
  if (plan.action === 'research') {
    requireValid(unique(plan.sources, new Set(snapshot.sources.map(source => source.id))).size, 'Empty source selection')
    return
  }
  requireValid(review?.status !== 'research', 'Research required')
  requireValid(plan.action === 'patch' || plan.action === 'rewrite', 'Unknown action')
  const allowed = plan.action === 'rewrite'
    ? [DOCUMENT]
    : snapshot.blocks.map(block => block.id)
  requireValid(unique(plan.targets, new Set(allowed)).size, 'Empty write selection')
  unique(plan.issues, review && new Set(review.issues.filter(issue => issue.status === 'open').map(issue => issue.id)))
}

export interface RevisionInput {
  before: Snapshot
  after: Snapshot
  plan: RevisionPlan | ResearchPlan
  /** When applying a stored plan pass its original input fingerprint. */
  base?: Pick<Snapshot, 'hash' | 'sourcesHash'>
}

/** Reject the entire candidate on the first unauthorized change. */
export function verifyRevision(input: RevisionInput) {
  const before = createSnapshot(input.before)
  const after = createSnapshot(input.after)
  const { plan, base = input.before } = input
  requireValid(before.hash === base.hash && before.sourcesHash === base.sourcesHash, 'Stale revision base')
  validatePlan(plan, before)
  const diff = compareSnapshots(before, after)
  if (plan.action === 'research') {
    requireValid(before.hash === after.hash, 'Research changed blocks')
    verifyValues(before.sources, after.sources, plan.sources)
  }
  else {
    requireValid(before.sourcesHash === after.sourcesHash, 'Revision changed sources')
    if (plan.action === 'patch')
      verifyValues(before.blocks, after.blocks, plan.targets)
  }
  return diff
}

function verifyValues(before: Snapshot['sources'], after: Snapshot['sources'], allowed: readonly string[]) {
  const ids = new Set(allowed)
  const masked = before.map((item, index) => ids.has(item.id) && after[index]
    ? { ...item, value: after[index].value }
    : item)
  requireValid(digest(masked) === digest(after), 'Unauthorized revision')
}
