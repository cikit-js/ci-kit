import { expect, it, vi } from 'vitest'
import { createSnapshot, defineReview, DOCUMENT, planReview, verifyReview } from '../src'
import { checks, pass, reviewer, rule, sample } from './helpers'

it('freezes JSON and rejects ambiguous or lossy input', () => {
  const snapshot = sample()
  expect(Object.isFrozen(snapshot.blocks[1])).toBe(true)
  expect(createSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  const block = snapshot.blocks[0]
  for (const blocks of [
    [block, block],
    [snapshot.blocks[1]],
    [
      { ...block, id: DOCUMENT }
    ],
    [
      { ...block, value: undefined }
    ],
    [
      {
        ...block,
        value: new Date()
      }
    ]
  ])
    expect(() => createSnapshot({ blocks })).toThrow()
})

it('propagates sources through cycles and preserves unaffected checks', async () => {
  const review = defineReview({
    reviewers: [reviewer],
    policy: pass
  })
  const first = await review.run({
    snapshot: sample()
  })
  expect(planReview({
    snapshot: sample(),
    rules: [rule],
    previous: first
  }).requested).toEqual([])
  const second = await review.run({
    snapshot: sample('A', 2),
    previous: first
  })
  expect(second.affected.map(task => task.target)).toEqual(['body', 'figure', 'summary'])
  expect(second.reused.map(task => task.target)).toEqual(['title'])
  expect(second.checked).toHaveLength(3)
  expect(second.unchecked).toEqual([])
  expect(verifyReview(first.receipt!, first, sample(), review)).toBe(true)
  expect(verifyReview(first.receipt!, first, sample('B'), review)).toBe(false)
  expect(verifyReview(first.receipt!, { ...first, issues: [], checked: [] }, sample(), review)).toBe(false)
})

it('invalidates dynamic dependencies and removed edges', async () => {
  const engine = defineReview({
    reviewers: [
      {
        ...reviewer,
        run: batch => checks(batch).map(check => check.target === 'body'
          ? {
              ...check,
              dependencies: {
                blocks: ['title']
              }
            }
          : check)
      }
    ],
    policy: pass
  })
  const previous = await engine.run({
    snapshot: sample()
  })
  const snapshot = sample('B')
  const next = await engine.run({ snapshot, previous })
  expect(next.checked.map(task => task.target)).toEqual(['title', 'body', 'figure', 'summary'])
  const detached = createSnapshot({
    ...snapshot,
    blocks: snapshot.blocks.map(block => block.id === 'figure'
      ? { ...block, dependencies: [] }
      : block)
  })
  expect((await engine.run({ snapshot: detached, previous: next })).checked.map(task => task.target)).toEqual(['figure', 'summary'])
})

it('handles insertions, order, rule and policy versions independently', async () => {
  const run = vi.fn(checks)
  const build = (version: string, policy = pass) => defineReview({
    reviewers: [
      {
        ...reviewer,
        run,
        rules: [
          rule,
          { id: 'score', version, scope: 'document' }
        ]
      }
    ],
    policy
  })
  const snapshot = sample()
  const first = await build('1').run({ snapshot })
  const second = await build('2').run({ snapshot, previous: first })
  expect(second.requested.map(task => task.target)).toEqual([DOCUMENT])
  const updated = build('2', { ...pass, version: '2' })
  const third = await updated.run({ snapshot, previous: second })
  expect(third.reused).toHaveLength(5)
  expect(run).toHaveBeenCalledTimes(2)
  expect(verifyReview(second.receipt!, second, snapshot, updated)).toBe(false)
  const reordered = createSnapshot({
    ...snapshot,
    blocks: [...snapshot.blocks].reverse()
  })
  const fourth = await updated.run({ snapshot: reordered, previous: third })
  expect(fourth.checked.map(task => task.target)).toEqual([DOCUMENT])
  expect(fourth.diff.moved).toHaveLength(4)
  const inserted = createSnapshot({
    ...reordered,
    blocks: [
      ...reordered.blocks,
      { id: 'new', value: 0, kind: 'item' }
    ]
  })
  expect((await updated.run({ snapshot: inserted, previous: fourth })).requested.map(item => item.target)).toEqual(['new', DOCUMENT])
})

it('cannot approve an empty plan or infer a decision', async () => {
  const review = defineReview({
    reviewers: [reviewer]
  })
  expect((await review.run({
    snapshot: sample()
  })).status).toBe('incomplete')
  expect((await defineReview({ reviewers: [], policy: pass }).run({
    snapshot: sample()
  })).receipt).toBeUndefined()
})
