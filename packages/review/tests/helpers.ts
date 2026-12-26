import type { Batch, Check, Policy, Rule } from '../src'
import { createSnapshot } from '../src'

export const rule: Rule = { id: 'check', version: '1', scope: 'related' }
export const pass: Policy = {
  version: '1',
  decide: () => ({ status: 'passed' })
}

export function checks(batch: Batch): Check[] {
  return batch.tasks.map(({ target, rule }) => ({
    target,
    rule,
    result: true,
    evidence: [target]
  }))
}

export function sample(title = 'A', source = 1) {
  return createSnapshot({
    blocks: [
      { id: 'title', kind: 'text', value: title },
      {
        id: 'body',
        kind: 'text',
        value: 'x',
        sources: ['S']
      },
      {
        id: 'figure',
        kind: 'image',
        value: 'hash',
        dependencies: ['body', 'summary']
      },
      {
        id: 'summary',
        kind: 'text',
        value: 'y',
        dependencies: ['figure']
      }
    ],
    sources: [
      { id: 'S', value: source }
    ]
  })
}

export const reviewer = {
  id: 'one',
  version: '1',
  rules: [rule],
  run: checks
}
