import { describe, expect, it } from 'vitest'
import { readVerdict, vetoReason } from '../src/verdict'

describe('readVerdict', () => {
  it('reads the documented judgement material', () => {
    expect(readVerdict({
      verdict: 'reject',
      reason: '平均寿命那句没给出处',
      score: 0.2,
      issues: ['缺出处', ''],
      suggestions: ['补来源']
    })).toEqual({
      verdict: 'reject',
      reason: '平均寿命那句没给出处',
      score: 0.2,
      issues: ['缺出处'],
      suggestions: ['补来源'],
      done: undefined
    })
  })

  it('reads finished only from an explicit true', () => {
    // The engine quiets a seat on `finished`, so the only safe reading is the
    // literal boolean. Anything else keeps the seat in the room.
    expect(readVerdict({ verdict: 'pass', finished: true }).finished).toBe(true)
    expect(readVerdict({ verdict: 'pass', finished: false }).finished).toBeUndefined()
    expect(readVerdict({ verdict: 'pass', finished: 'true' }).finished).toBeUndefined()
    expect(readVerdict({ verdict: 'pass', finished: 1 }).finished).toBeUndefined()
    expect(readVerdict({ verdict: 'pass' }).finished).toBeUndefined()
  })

  it('keeps only the non-empty output fields a seat filled', () => {
    expect(readVerdict({
      output: { title: '标题', content: '  正文  ' }
    }).output).toEqual({
      title: '标题',
      content: '正文'
    })
    // An empty field is not settled; a half-filled meeting must not read whole.
    expect(readVerdict({
      output: { title: '标题', content: '   ' }
    }).output).toEqual({ title: '标题' })
    expect(readVerdict({
      output: { title: '', content: '' }
    }).output).toBeUndefined()
    expect(readVerdict({ output: {} }).output).toBeUndefined()
    expect(readVerdict({ output: 'title' }).output).toBeUndefined()
    expect(readVerdict({}).output).toBeUndefined()
  })

  it('never infers a verdict from anything but the verdict field', () => {
    expect(readVerdict({ approved: true }).verdict).toBeUndefined()
    expect(readVerdict({ approved: false }).verdict).toBeUndefined()
    expect(readVerdict('否决：理由').verdict).toBeUndefined()
    expect(readVerdict(null).verdict).toBeUndefined()
    expect(readVerdict([
      { verdict: 'pass' }
    ]).verdict).toBeUndefined()
  })

  it('drops a score outside 0–1', () => {
    expect(readVerdict({ verdict: 'pass', score: 4 }).score).toBeUndefined()
    expect(readVerdict({ verdict: 'pass', score: -1 }).score).toBeUndefined()
  })

  it('ignores a verdict word it does not define', () => {
    expect(readVerdict({ verdict: 'approved' }).verdict).toBeUndefined()
  })
})

describe('vetoReason', () => {
  it('prefers the stated reason', () => {
    expect(vetoReason({ reason: '提到具体金额' }, '否决')).toBe('提到具体金额')
  })

  it('falls back to the issues a veto is backed by', () => {
    expect(vetoReason({
      issues: ['缺出处', '口径不明']
    }, '')).toBe('缺出处；口径不明')
  })

  it('reads the reason after a plain-text marker', () => {
    expect(vetoReason({}, '否决：这句话会被截图传播')).toBe('这句话会被截图传播')
    expect(vetoReason({}, 'REJECT: no source')).toBe('no source')
  })

  it('reports nothing when a veto says nothing', () => {
    expect(vetoReason({}, '否决')).toBe('')
    expect(vetoReason({}, '否决：')).toBe('')
    expect(vetoReason({}, '')).toBe('')
  })
})
