import type { Statement } from '../src/prompt'
import { describe, expect, it } from 'vitest'
import { estimateTokens, trimPool } from '../src/engine'

describe('estimateTokens', () => {
  it('counts a Han character as about one token', () => {
    expect(estimateTokens('一二三四五')).toBe(5)
  })

  it('counts latin text at about four characters per token', () => {
    expect(estimateTokens('abcdefgh')).toBe(2)
  })

  it('counts an empty statement as nothing', () => {
    expect(estimateTokens('')).toBe(0)
  })
})

describe('trimPool', () => {
  function statement(content: string, at = '2026-11-06T08:00:00+08:00'): Statement {
    return {
      seat: 'a',
      name: '阿甲',
      role: '甲',
      at,
      status: 'completed',
      content
    }
  }

  it('keeps everything that fits', () => {
    const pool = [
      statement('一'),
      statement('二')
    ]
    expect(trimPool(pool, 10)).toEqual({ kept: pool, dropped: 0 })
  })

  it('drops the oldest statements and counts them', () => {
    const pool = [
      statement('一'),
      statement('二'),
      statement('三')
    ]
    const result = trimPool(pool, 2)
    expect(result.kept.map(item => item.content)).toEqual(['二', '三'])
    expect(result.dropped).toBe(1)
  })

  it('always keeps the newest statement even when it alone exceeds the cap', () => {
    const pool = [
      statement('一'),
      statement('很长的发言'.repeat(100))
    ]
    const result = trimPool(pool, 5)
    expect(result.kept).toHaveLength(1)
    expect(result.kept[0]!.content.startsWith('很长的发言')).toBe(true)
  })

  it('leaves an empty pool alone', () => {
    expect(trimPool([], 10)).toEqual({ kept: [], dropped: 0 })
  })
})
