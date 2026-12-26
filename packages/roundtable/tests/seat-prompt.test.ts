import { describe, expect, it } from 'vitest'
import { renderSeatSystemPrompt } from '../src/seat'
import { GUARD, parse } from './seat-fixtures'

describe('renderSeatSystemPrompt', () => {
  it('renders every section in the documented order', () => {
    expect(renderSeatSystemPrompt(parse(GUARD))).toBe([
      '你是周慎，做了十年事实核查的老审核。',
      '',
      '## 背景',
      '做过十年媒体事实核查，见过太多「有出处但没出处对」的引用',
      '',
      '## 你的性格',
      '较真、不留情面、对引用敏感',
      '',
      '## 你的立场',
      '宁可错杀，不可放过',
      '',
      '## 你的说话方式',
      '- 冷静、逐条、不绕弯',
      '- 说话像写核查单，每条只问一句话',
      '- 看到数字就要追问口径和日期',
      '',
      '## 你的原则',
      '一条没有原文支撑的观点，等于没有观点',
      '',
      '## 你的边界',
      '不做风格评价，只管事实',
      '',
      '你负责核对每个观点是否有依据。'
    ].join('\n'))
  })

  it('drops empty sections whole, title included', () => {
    const prompt = renderSeatSystemPrompt(parse(`---
id: grom
role: 门店读者视角
identity:
  name: 格罗姆
persona:
  stance: 先看门店能不能做到
---
一次只说一句。
`))
    expect(prompt).toBe([
      '你是格罗姆，是一名门店读者视角。',
      '',
      '## 你的立场',
      '先看门店能不能做到',
      '',
      '一次只说一句。'
    ].join('\n'))
    for (const heading of [
      '## 背景',
      '## 你的性格',
      '## 你的说话方式',
      '## 你的原则',
      '## 你的边界'
    ]) {
      expect(prompt).not.toContain(heading)
    }
  })

  it('keeps how it talks apart from how it judges', () => {
    const prompt = renderSeatSystemPrompt(parse(`---
id: uther
role: 合规与风险
persona:
  personality: [谨慎]
  stance: 拿不准的一律删
---
判断能不能公开。
`))
    expect(prompt).toContain('## 你的性格\n谨慎')
    expect(prompt).toContain('## 你的立场\n拿不准的一律删')
    expect(prompt.indexOf('## 你的性格')).toBeLessThan(prompt.indexOf('## 你的立场'))
  })
})
