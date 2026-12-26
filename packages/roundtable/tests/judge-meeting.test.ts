import type { Seat } from '../src/seat'
import type { Table } from '../src/table'
import { describe, expect, it } from 'vitest'
import { readFrontmatter } from '../src/frontmatter'
import { parseSeat } from '../src/seat'
import { judgeMeeting } from '../src/verdict'

function seat(source: string): Seat {
  return parseSeat(readFrontmatter(source, 'f.md'), 'f.md')
}

const TABLE: Table = {
  title: '裁决',
  durationMs: 180_000,
  maxPoolTokens: 3000,
  threshold: 0.6,
  onVeto: 'abort',
  maxAttempts: 1
}

const GROM = seat(`---
id: grom
role: 门店读者视角
seat:
---`)
const JAINA = seat(`---
id: jaina
role: 品牌与表达
seat:
---`)
const UTHER = seat(`---
id: uther
role: 合规与风险
seat:
  canVeto: true
---`)

describe('judgeMeeting', () => {
  it('passes when the weighted share reaches the threshold', () => {
    const judgement = judgeMeeting(
      [GROM, JAINA, UTHER],
      [
        {
          seatId: 'grom',
          weight: 1,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'jaina',
          weight: 1,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'uther',
          weight: 1,
          vote: 'reject',
          veto: false
        }
      ],
      { ...TABLE, threshold: 0.6 }
    )
    expect(judgement.score).toBeCloseTo(2 / 3)
    expect(judgement.passed).toBe(true)
    expect(judgement.rejected).toEqual(['uther'])
  })

  it('fails when the weighted share falls short', () => {
    const judgement = judgeMeeting(
      [GROM, JAINA, UTHER],
      [
        {
          seatId: 'grom',
          weight: 1,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'jaina',
          weight: 1,
          vote: 'reject',
          veto: false
        },
        {
          seatId: 'uther',
          weight: 1,
          vote: 'reject',
          veto: false
        }
      ],
      TABLE
    )
    expect(judgement.score).toBeCloseTo(1 / 3)
    expect(judgement.passed).toBe(false)
  })

  it('counts weight instead of heads', () => {
    const judgement = judgeMeeting(
      [GROM, JAINA, UTHER],
      [
        {
          seatId: 'grom',
          weight: 3,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'jaina',
          weight: 1,
          vote: 'reject',
          veto: false
        },
        {
          seatId: 'uther',
          weight: 1,
          vote: 'reject',
          veto: false
        }
      ],
      TABLE
    )
    expect(judgement.weights).toEqual({ pass: 3, total: 5 })
    expect(judgement.passed).toBe(true)
  })

  it('lets any veto-capable objection block the meeting', () => {
    const judgement = judgeMeeting(
      [GROM, JAINA, UTHER],
      [
        {
          seatId: 'grom',
          weight: 10,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'jaina',
          weight: 10,
          vote: 'pass',
          veto: false
        },
        {
          seatId: 'uther',
          weight: 1,
          vote: 'reject',
          veto: true
        }
      ],
      TABLE
    )
    expect(judgement.passed).toBe(false)
    expect(judgement.vetoed).toEqual(['uther'])
    // The score still reports what the table thought; the veto is separate.
    expect(judgement.score).toBeCloseTo(20 / 21)
  })

  it('leaves absent seats out of the denominator', () => {
    const judgement = judgeMeeting(
      [GROM, JAINA, UTHER],
      [
        {
          seatId: 'grom',
          weight: 1,
          vote: 'pass',
          veto: false
        }
      ],
      TABLE
    )
    expect(judgement.score).toBe(1)
    // One of three asked is 33%, which would read as a decision the table never made.
    expect(judgement.passed).toBe(true)
    expect(judgement.absent).toEqual(['jaina', 'uther'])
  })

  it('never passes a table where nobody voted', () => {
    const judgement = judgeMeeting([GROM, JAINA], [], TABLE)
    expect(judgement.score).toBe(0)
    expect(judgement.passed).toBe(false)
    expect(judgement.absent).toEqual(['grom', 'jaina'])
  })

  it('ignores a vote from a seat that is not attending', () => {
    const disabled = seat(`---
id: ghost
role: 幽灵
enabled: false
seat:
---`)
    const judgement = judgeMeeting(
      [GROM, disabled],
      [
        {
          seatId: 'grom',
          weight: 1,
          vote: 'reject',
          veto: false
        },
        {
          seatId: 'ghost',
          weight: 100,
          vote: 'pass',
          veto: false
        }
      ],
      TABLE
    )
    expect(judgement.weights.total).toBe(1)
    expect(judgement.passed).toBe(false)
  })

  it('honours a threshold of 1 and of 0 at the edges', () => {
    const pass = [
      {
        seatId: 'grom',
        weight: 1,
        vote: 'pass' as const,
        veto: false
      }
    ]
    expect(judgeMeeting([GROM], pass, { ...TABLE, threshold: 1 }).passed).toBe(true)
    expect(judgeMeeting([GROM], pass, { ...TABLE, threshold: 0 }).passed).toBe(true)
    // Even at a threshold of 0 a unanimous rejection is still a rejection.
    const reject = [
      {
        seatId: 'grom',
        weight: 1,
        vote: 'reject' as const,
        veto: false
      }
    ]
    expect(judgeMeeting([GROM], reject, { ...TABLE, threshold: 0 }).passed).toBe(false)
  })

  it('needs at least one vote to pass, whatever the threshold', () => {
    expect(judgeMeeting([GROM], [], { ...TABLE, threshold: 0 }).passed).toBe(false)
  })
})
