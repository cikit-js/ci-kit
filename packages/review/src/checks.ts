import type { SnapshotIndex } from './plan'
import type { Batch, Check, Coverage, Report, ReviewIssue, Rule } from './types'
import { fingerprint, inputs, key } from './plan'
import { digest, immutable, nonempty, requireValid, unique } from './snapshot'

export function validateBatch(batch: Batch, checks: readonly Check[]) {
  requireValid(Boolean(Array.isArray(checks)), 'Invalid checks')
  unique(checks.map(key), new Set(batch.tasks.map(key)))
  const sources = new Set(batch.snapshot.sources.map(source => source.id))
  const blocks = new Set(batch.snapshot.blocks.map(block => block.id))
  const open = Map.groupBy(batch.open, key)
  for (const check of checks) {
    requireValid(check.result != null && Object.hasOwn(check, 'evidence'), 'Missing result or evidence')
    unique(check.dependencies?.blocks ?? [], blocks)
    unique(check.dependencies?.sources ?? [], sources)
    const updates = check.updates ?? []
    unique(updates.map(update => update.id), new Set(open.get(key(check))?.map(issue => issue.id)))
    for (const update of updates)
      requireValid(nonempty(update.reason) && ['resolved', 'dismissed', 'open'].includes(update.status), 'Invalid issue update')
    const keys = []
    for (const finding of check.issues ?? []) {
      requireValid(nonempty(finding.reason) && nonempty(finding.severity), 'Invalid issue')
      if (finding.key !== undefined)
        keys.push(finding.key)
    }
    unique(keys)
  }
  return immutable(checks)
}

/** Finalize the graph only after merging all parallel batches. */
export function bindCoverage(index: SnapshotIndex, rules: ReadonlyMap<string, Rule>, checked: Coverage[], reused: Coverage[]) {
  const graph = new Map([
    ...checked,
    ...reused
  ].map(entry => [
    key(entry),
    entry
  ]))
  for (const entry of checked) {
    const rule = rules.get(entry.rule)!
    entry.inputs = inputs(index, entry.target, rule, graph)
    entry.fingerprint = fingerprint(index, rule, entry.inputs)
  }
}

/** Commit issue transitions only after every batch has returned complete coverage. */
export function reconcile(previous: Report | undefined, checked: Coverage[]) {
  const issues: ReviewIssue[] = structuredClone(previous?.issues ?? [])
  const byId = new Map(issues.map((issue, index) => [issue.id, index]))
  const updated = new Set<string>()
  for (const entry of checked) {
    const { round, reviewer, fingerprint, check, rule, target } = entry
    for (const update of check.updates ?? []) {
      const issue = issues[byId.get(update.id)!]
      requireValid(issue && issue.status === 'open' && key(issue) === key(check), 'Unknown open issue')
      issue.status = update.status
      if (update.status === 'open')
        issue.lastSeen = round
      issue.history.push({
        round,
        reviewer,
        fingerprint,
        reason: update.reason,
        status: update.status
      })
      updated.add(issue.id)
    }
    for (const [index, finding] of (check.issues ?? []).entries()) {
      const id = digest([target, rule, finding.key ?? [round, index]])
      requireValid(!updated.has(id), 'Conflicting issue updates')
      const position = byId.get(id) ?? issues.length
      const old = issues[position]
      requireValid(!old || old.status === 'open' || entry.reason !== 'open', 'Cannot reopen unchanged issue')
      const issue: ReviewIssue = {
        ...finding,
        rule,
        target,
        id,
        firstSeen: old?.firstSeen ?? round,
        lastSeen: round,
        status: 'open',
        history: [
          ...old?.history ?? [],
          {
            round,
            reviewer,
            fingerprint,
            reason: finding.reason,
            status: 'open'
          }
        ]
      }
      issues[position] = issue
      byId.set(id, position)
      updated.add(id)
    }
  }
  // Group in report order, independent of the order reviewers completed their checks.
  const visible = Map.groupBy(issues.filter(issue => issue.status === 'open' || updated.has(issue.id)), key)
  for (const entry of checked)
    entry.issueIds = visible.get(key(entry))?.map(issue => issue.id) ?? []
  return issues
}
