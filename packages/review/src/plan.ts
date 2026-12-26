import type { Block, Snapshot, Source } from './snapshot'
import type { Coverage, Item, Policy, References, Report, ReviewPlan, Rule, Task } from './types'
import { compareSnapshots, createSnapshot, digest, DOCUMENT, immutable, nonempty, requireValid, unique } from './snapshot'

export function key(item: Item) {
  return JSON.stringify([item.target, item.rule])
}

export interface SnapshotIndex {
  snapshot: Snapshot
  blocks: ReadonlyMap<string, Block>
  sources: ReadonlyMap<string, Source>
}

/** Bound to one immutable snapshot. Never share indexes between review rounds. */
export function indexSnapshot(snapshot: Snapshot): SnapshotIndex {
  return {
    snapshot,
    blocks: new Map(snapshot.blocks.map(block => [block.id, block])),
    sources: new Map(snapshot.sources.map(source => [source.id, source]))
  }
}

export function inputs(index: SnapshotIndex, target: string, rule: Rule, graph: Map<string, Coverage>) {
  const nodes = index.blocks
  const blocks = new Set(rule.scope === 'document'
    ? nodes.keys()
    : [target])
  const extra = graph.get(key({ target, rule: rule.id }))?.check.dependencies ?? {}
  const sources = new Set<string>(extra.sources)
  for (const id of extra.blocks ?? [])
    blocks.add(id)
  for (const id of blocks) {
    const block = nodes.get(id)
    for (const source of block?.sources ?? [])
      sources.add(source)
    if (rule.scope === 'related') {
      const dynamic = graph.get(key({ target: id, rule: rule.id }))?.check.dependencies
      for (const source of dynamic?.sources ?? [])
        sources.add(source)
      for (const ref of dynamic?.blocks ?? [])
        blocks.add(ref)
      for (const ref of block?.dependencies ?? [])
        blocks.add(ref)
    }
  }
  if (rule.allSources || rule.scope === 'document')
    index.sources.forEach(source => sources.add(source.id))
  return {
    blocks: [...blocks].sort(),
    sources: [...sources].sort()
  }
}

export function fingerprint({ snapshot, blocks, sources }: SnapshotIndex, rule: Rule, refs: References) {
  return digest([
    refs.blocks?.map(id => blocks.get(id) ?? null) ?? [],
    refs.sources?.map(id => sources.get(id) ?? null) ?? [],
    rule.ordered || rule.scope === 'document'
      ? [
          ...blocks.keys()
        ]
      : [],
    rule.scope === 'document'
      ? snapshot.sourcesHash
      : null
  ])
}

interface PlanOptions {
  snapshot: Snapshot
  rules: readonly Rule[]
  previous?: Report
  reviewers?: Map<string, string>
  recheck?: Policy['recheck']
}

export function planReview({ snapshot, ...options }: PlanOptions): ReviewPlan {
  return planIndexed(indexSnapshot(createSnapshot(snapshot)), options)
}

export function planIndexed(index: SnapshotIndex, { rules, previous, reviewers, recheck }: Omit<PlanOptions, 'snapshot'>): ReviewPlan {
  const { snapshot } = index
  const missing = new Set(previous?.unchecked.map(key))
  unique(rules.map(rule => rule.id))
  const prior = new Map<string, Coverage>()
  for (const item of [
    ...previous?.status === 'failed' || previous?.status === 'incomplete'
      ? []
      : previous?.checked ?? [],
    ...previous?.reused ?? []
  ])
    prior.set(key(item), item)
  const open = new Set(previous?.issues.filter(issue => issue.status === 'open' && (!recheck || recheck(issue))).map(key))
  const plan: ReviewPlan = {
    diff: compareSnapshots(previous?.snapshot, snapshot),
    requested: [],
    reused: [],
    affected: []
  }

  const changed = new Set(plan.diff.changed)
  for (const rule of rules) {
    const versions = new Map<string | null, string>()
    requireValid(nonempty(rule.version) && ['document', 'block', 'related'].includes(rule.scope), 'Invalid rule')
    const targets = rule.scope === 'document'
      ? [DOCUMENT]
      : snapshot.blocks.filter(block => !rule.kinds || rule.kinds.includes(block.kind)).map(block => block.id)
    for (const target of targets) {
      const id = key({ target, rule: rule.id })
      const old = prior.get(id)
      const reviewerVersion = reviewers?.get(rule.id) ?? old?.reviewerVersion ?? null
      const version = versions.get(reviewerVersion) ?? digest([rule, reviewerVersion])
      versions.set(reviewerVersion, version)
      const refs = inputs(index, target, rule, prior)
      let reason: Task['reason']
      if (!old) {
        reason = missing.has(id)
          ? 'missing'
          : 'new'
      }
      else if (old.version !== version) {
        reason = 'version'
      }
      else if (fingerprint(index, rule, refs) !== old.fingerprint) {
        reason = 'input'
      }
      else if (open.has(id)) {
        reason = 'open'
      }
      else {
        plan.reused.push(old)
        continue
      }
      const task = {
        target,
        rule: rule.id,
        version,
        reviewerVersion,
        inputs: refs,
        reason
      }
      plan.requested.push(task)
      if (old && reason === 'input' && !changed.has(target))
        plan.affected.push(task)
    }
  }
  return immutable(plan)
}
