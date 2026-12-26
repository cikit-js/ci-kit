import type { Check, Reviewer } from '../src'
import { expect, it, vi } from 'vitest'
import { createSnapshot, defineReview } from '../src'
import { checks, pass, reviewer, sample } from './helpers'

const finding = { key: 'A', severity: 'custom', reason: 'mismatch' }
const report: Reviewer = {
  ...reviewer,
  run: batch => checks(batch).map(check => ['title', 'body'].includes(check.target)
    ? {
        ...check,
        issues: [finding]
      }
    : check)
}

it('keeps omitted issues and tracks targeted resolutions without touching read-only blocks', async () => {
  const review = defineReview({
    reviewers: [
      {
        ...reviewer,
        run(batch, usage) {
          if (batch.round === 1)
            return report.run(batch, usage)
          expect(batch.readOnly).toEqual(['figure', 'summary'])
          return checks(batch).map(check => check.target === 'body'
            ? check
            : {
                ...check,
                updates: [
                  { id: batch.open[0].id, status: 'resolved', reason: 'fixed' }
                ]
              })
        }
      }
    ],
    policy: {
      version: '1',
      decide: data => ({
        status: data.issues.some(issue => issue.status === 'open')
          ? 'revise'
          : 'passed'
      })
    }
  })
  const previous = await review.run({
    snapshot: sample()
  })
  const second = await review.run({
    snapshot: sample('B'),
    previous
  })
  expect(second.status).toBe('revise')
  expect(second.issues.map(issue => issue.status)).toEqual(['resolved', 'open'])
  expect(second.issues[0].history).toHaveLength(2)
  expect(second.issues[1].lastSeen).toBe(1)
  expect(previous.issues[0].status).toBe('open')
  const next = sample('B')
  const removed = await review.run({
    snapshot: createSnapshot({
      ...next,
      blocks: next.blocks.slice(1)
    }),
    previous: second
  })
  expect(removed.diff.removed).toEqual(['title'])
  expect(removed.issues).toEqual(second.issues)
})

it('refuses incomplete, duplicate, out-of-scope and conflicting replies before policy', async () => {
  const snapshot = sample()
  const previous = await defineReview({
    reviewers: [report],
    policy: pass
  }).run({ snapshot })
  const decide = vi.fn(pass.decide)
  const mutations: ((checks: Check[]) => Check[])[] = [
    list => list.slice(1),
    list => [...list, list[0]],
    list => [
      { ...list[0], target: 'summary' },
      list[1]
    ],
    list => [
      {
        ...list[0],
        updates: [
          { id: previous.issues[1].id, status: 'resolved', reason: 'x' }
        ]
      },
      list[1]
    ],
    list => [
      {
        ...list[0],
        issues: [finding],
        updates: [
          { id: previous.issues[0].id, status: 'resolved', reason: 'x' }
        ]
      },
      list[1]
    ]
  ]
  for (const mutate of mutations) {
    const engine = defineReview({
      reviewers: [
        {
          ...reviewer,
          run: batch => mutate(checks(batch))
        }
      ],
      policy: { ...pass, decide }
    })
    const result = await engine.run({ snapshot, previous })
    expect(result.receipt).toBeUndefined()
    expect(result.issues).toEqual(previous.issues)
  }
  expect(decide).not.toHaveBeenCalled()
})

it('bounds concurrency, accounts for failed calls and commits in plan order', async () => {
  let active = 0
  let max = 0
  const review = defineReview({
    concurrency: 2,
    reviewers: [
      {
        ...reviewer,
        batchSize: 1,
        async run(batch, usage) {
          max = Math.max(++active, max)
          usage({ requests: 1 })
          await new Promise(resolve => setTimeout(resolve, batch.tasks[0].target === 'title'
            ? 20
            : 1))
          active--
          if (batch.tasks[0].target === 'figure')
            throw new Error('offline')
          return checks(batch)
        }
      }
    ],
    policy: pass
  })
  const result = await review.run({
    snapshot: sample()
  })
  expect(result.status).toBe('failed')
  expect(result.usage.requests).toBe(3)
  expect(max).toBe(2)
  expect(result.checked.map(task => task.target)).toEqual(['title', 'body'])
  expect(result.unchecked.map(task => task.target)).toEqual(['figure', 'summary'])
})
