import { expect, it } from 'vitest'
import { createSnapshot, defineReview, planReview } from '../src'
import { checks, pass, reviewer, rule, sample } from './helpers'

it('keeps planned order and issue ownership across reversed results and concurrent batches', async () => {
  const rules = [
    rule,
    { ...rule, id: 'second' }
  ]
  const snapshot = sample()
  const review = defineReview({
    concurrency: 2,
    policy: pass,
    reviewers: [
      {
        ...reviewer,
        rules,
        batchSize: 3,
        run(batch) {
          if (batch.round === 1) {
            return checks(batch).reverse().map(check => ({
              ...check,
              issues: ['A', 'B'].map(key => ({ key, reason: key, severity: 'note' }))
            }))
          }
          expect(batch.open).toHaveLength(batch.tasks.length * 2)
          return checks(batch).reverse().map((check) => {
            const relevant = batch.open.filter(issue => issue.target === check.target && issue.rule === check.rule)
            expect(relevant.map(issue => issue.key)).toEqual(['A', 'B'])
            return {
              ...check,
              updates: [
                { id: relevant[0].id, status: 'resolved' as const, reason: 'corrected' }
              ],
              issues: [
                { key: 'B', reason: 'still open', severity: 'note' }
              ]
            }
          })
        }
      }
    ]
  })
  const previous = await review.run({ snapshot })
  const next = await review.run({ snapshot, previous })
  const plan = planReview({ snapshot, previous, rules })
  expect(next.checked.map(({ rule, target }) => [rule, target])).toEqual(plan.requested.map(({ rule, target }) => [rule, target]))
  expect(next.checked.map(entry => entry.issueIds)).toEqual(previous.checked.map(entry => entry.issueIds))
  expect(next.issues.map(issue => issue.status)).toEqual(Array.from({ length: 8 }, () => ['resolved', 'open']).flat())
  expect(next.issues.every(issue => issue.history.length === 2)).toBe(true)
})

it('isolates indexes from concurrent runs using the same ids with different sources', async () => {
  const review = defineReview({
    reviewers: [reviewer],
    policy: pass
  })
  const snapshot = sample()
  const previous = await review.run({ snapshot })
  const changed = createSnapshot({
    blocks: snapshot.blocks,
    sources: [
      { id: 'S', value: 42 }
    ]
  })
  const [a, b] = await Promise.all([snapshot, changed].map(snapshot => review.run({ snapshot, previous })))
  expect(a.reused).toHaveLength(4)
  expect(b.checked.map(entry => entry.target)).toEqual(['body', 'figure', 'summary'])
  expect(b.reused.map(entry => entry.target)).toEqual(['title'])
})
