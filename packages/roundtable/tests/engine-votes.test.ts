import type { Statement } from '../src/prompt'
import { describe, expect, it } from 'vitest'
import { finalVotes } from '../src/engine'
import { seat } from './engine-fixtures'

describe('finalVotes', () => {
  function voting(seatSource: string) {
    return seat(seatSource)
  }

  const GROM = voting(`---
id: grom
role: 读者
seat:
---`)
  const UTHER = voting(`---
id: uther
role: 合规
seat:
  canVeto: true
---`)

  function said(seatId: string, structured: unknown, content = '说一句'): Statement {
    return {
      seat: seatId,
      name: seatId,
      role: '',
      at: '2026-11-06T08:00:00+08:00',
      status: 'completed',
      content,
      structured,
      verdict: (structured as { verdict?: 'pass' | 'reject' })?.verdict
    }
  }

  it('takes the last statement of each seat as its word', () => {
    const votes = finalVotes([GROM], [
      said('grom', { verdict: 'reject' }),
      said('grom', { verdict: 'pass' })
    ])
    expect(votes).toEqual([
      {
        seatId: 'grom',
        weight: 1,
        vote: 'pass',
        veto: false
      }
    ])
  })

  it('collects one vote per seat, not one per statement', () => {
    const votes = finalVotes([GROM, UTHER], [
      said('grom', { verdict: 'pass' }),
      said('uther', { verdict: 'pass' }),
      said('grom', { verdict: 'pass' })
    ])
    expect(votes.map(vote => vote.seatId)).toEqual(['grom', 'uther'])
  })

  it('treats a plain-text seat as speaking, not voting', () => {
    const plain = voting(`---
id: jaina
role: 表达
---`)
    expect(finalVotes([plain], [
      said('jaina', undefined, '通过')
    ])).toEqual([])
  })

  it('treats a statement without a verdict as not having voted', () => {
    expect(finalVotes([GROM], [
      said('grom', { reason: '还没想好' })
    ])).toEqual([])
  })

  it('only grants a veto to a seat that holds one and states a reason', () => {
    expect(finalVotes([UTHER], [
      said('uther', { verdict: 'reject', reason: '会被投诉' })
    ]))
      .toEqual([
        {
          seatId: 'uther',
          weight: 1,
          vote: 'reject',
          veto: true
        }
      ])
    // No reason on a structured veto: it is recorded, but it cannot block.
    expect(finalVotes([UTHER], [
      said('uther', { verdict: 'reject' })
    ])[0]!.veto).toBe(false)
    // A reason after a marker is a reason; the opening 「说一句」 is not.
    expect(finalVotes([UTHER], [
      said('uther', { verdict: 'reject' }, '说一句\n否决：会被投诉')
    ])[0]!.veto).toBe(true)
    // Rejecting without veto power is a vote, never a veto.
    expect(finalVotes([GROM], [
      said('grom', { verdict: 'reject', reason: '不好' })
    ])[0]!.veto).toBe(false)
  })

  it('keeps weight from the seat', () => {
    const heavy = voting(`---
id: grom
role: 读者
seat:
  weight: 3
---`)
    expect(finalVotes([heavy], [
      said('grom', { verdict: 'pass' })
    ])[0]!.weight).toBe(3)
  })
})
