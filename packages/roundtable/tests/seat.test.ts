import { describe, expect, it } from 'vitest'
import { SEAT_DEFAULTS, SeatError } from '../src/seat'
import { GUARD, parse } from './seat-fixtures'

describe('parseSeat', () => {
  it('reads the contract example field for field', () => {
    const seat = parse(GUARD)
    expect(seat.id).toBe('guard')
    expect(seat.role).toBe('事实审核')
    expect(seat.enabled).toBe(true)
    expect(seat.identity).toEqual({
      name: '周慎',
      avatar: '🛡️',
      title: '做了十年事实核查的老审核',
      background: '做过十年媒体事实核查，见过太多「有出处但没出处对」的引用'
    })
    expect(seat.persona.personality).toEqual(['较真', '不留情面', '对引用敏感'])
    expect(seat.persona.stance).toBe('宁可错杀，不可放过')
    expect(seat.seat).toEqual({
      canVeto: true,
      weight: 2,
      maxTokens: 80,
      tools: [],
      maxToolCalls: 4,
      fallback: 'skip'
    })
    expect(seat.body).toBe('你负责核对每个观点是否有依据。')
  })

  it('applies every documented default when a seat says nothing', () => {
    const seat = parse(`---
id: grom
role: 门店读者视角
---
一次只说一句。
`)
    expect(seat.seat.canVeto).toBe(false)
    expect(seat.seat.weight).toBe(1)
    expect(seat.seat.maxTokens).toBe(SEAT_DEFAULTS.maxTokens)
    expect(seat.seat.fallback).toBe('skip')
    expect(seat.enabled).toBe(true)
  })

  it('falls the name back to the role', () => {
    const seat = parse(`---
id: grom
role: 门店读者视角
---`)
    expect(seat.identity.name).toBe('门店读者视角')
  })

  it('accepts a seat that is not attending', () => {
    const seat = parse(`---
id: grom
role: 读者
enabled: false
---`)
    expect(seat.enabled).toBe(false)
  })

  it('reads the tools allowlist and per-turn tool budget', () => {
    const seat = parse(`---
id: cairne
role: 行业观察
seat:
  tools: [topic-history.check, industry-news.search]
  maxToolCalls: 3
---`)
    expect(seat.seat.tools).toEqual(['topic-history.check', 'industry-news.search'])
    expect(seat.seat.maxToolCalls).toBe(3)
  })

  it('rejects an unknown group instead of ignoring it', () => {
    expect(() => parse(`---
id: grom
role: 读者
personna:
  stance: 保守
---`)).toThrow(/unknown field "personna"/)
  })

  it('rejects an unknown field inside a group', () => {
    expect(() => parse(`---
id: grom
role: 读者
persona:
  temper: 急躁
---`)).toThrow(/unknown field.*persona.*temper/)
  })

  it('requires id and role', () => {
    expect(() => parse(`---
role: 读者
---`)).toThrow(/id is required/)
    expect(() => parse(`---
id: grom
---`)).toThrow(/role is required/)
  })

  it('rejects an id that cannot be used as an anchor', () => {
    expect(() => parse(`---
id: 周慎
role: 读者
---`)).toThrow(/letters, digits, underscore or hyphen/)
  })

  it('accepts the documented flat form', () => {
    const seat = parse(`---
id: jaina
role: 品牌与表达
name: 吉安娜
avatar: ✍️
weight: 2
---
一次只说一句。
`)
    expect(seat.identity.name).toBe('吉安娜')
    expect(seat.identity.avatar).toBe('✍️')
    expect(seat.seat.weight).toBe(2)
  })

  it('rejects a flat field that is also written inside its group', () => {
    expect(() => parse(`---
id: jaina
role: 品牌与表达
weight: 2
seat:
  weight: 3
---`)).toThrow(/declared both at the top level and inside seat/)
  })

  it('rejects the fields the one-discussion model removed', () => {
    expect(() => parse(`---
id: grom
role: 读者
seat:
  phase: [discuss]
---`)).toThrow(/unknown field.*phase/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  lead: true
---`)).toThrow(/unknown field.*lead/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  canPropose: true
---`)).toThrow(/unknown field.*canPropose/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  budget: 3
---`)).toThrow(/unknown field.*budget/)
  })

  it('rejects the removed sees field instead of ignoring it', () => {
    // Visibility is gone: everyone hears the same pool, so a seat file that still
    // carries `sees` is a stale contract, and silence would leave it in place.
    expect(() => parse(`---
id: grom
role: 读者
seat:
  sees: none
---`)).toThrow(/unknown field.*sees/)
  })

  it('does not convert types implicitly', () => {
    expect(() => parse(`---
id: grom
role: 读者
seat:
  weight: "two"
---`)).toThrow(/weight must be a number/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  canVeto: "yes"
---`)).toThrow(/canVeto must be true or false/)
    expect(() => parse(`---
id: grom
role: 读者
enabled: 0
---`)).toThrow(/enabled must be true or false/)
  })

  it('checks range and enum values', () => {
    expect(() => parse(`---
id: grom
role: 读者
seat:
  weight: 0
---`)).toThrow(/weight must be greater than 0/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  maxTokens: 0
---`)).toThrow(/maxTokens must be a positive integer/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  fallback: ignore
---`)).toThrow(/fallback must be skip, retry or abort/)
    expect(() => parse(`---
id: grom
role: 读者
seat:
  output: markdown
---`)).toThrow(/unknown field/)
  })

  it('labels an error with the file it came from', () => {
    try {
      parse(`---
role: 读者
---`)
    }
    catch (error) {
      expect(error).toBeInstanceOf(SeatError)
      expect((error as Error).message.startsWith('seat guard.md: ')).toBe(true)
      return
    }
    throw new Error('expected parse to fail')
  })
})
