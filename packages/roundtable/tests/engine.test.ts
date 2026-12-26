import { describe, expect, it } from 'vitest'
import { discuss } from '../src/engine'
import { callSeat } from '../src/engine/call'
import { A, B, loaded, seat } from './engine-fixtures'
import { fakeClock, stubText } from './helpers'

it('wraps natural speech and silent completion in the same roundtable shape', async () => {
  const plain = await callSeat(A, '聊聊', {
    callText: async () => ({ value: '这次改动挺有意思。', provider: 'stub', model: 'stub' })
  })
  expect(plain.structured).toEqual({ speech: '这次改动挺有意思。', finished: false })
  const done = await callSeat(A, '聊聊', {
    callText: async () => ({
      value: '',
      structured: {},
      provider: 'stub',
      model: 'stub'
    })
  })
  expect(done.structured).toEqual({ speech: '', finished: true })
})

describe('discuss', () => {
  it('lets every seat talk at once and share the pool', async () => {
    const clock = fakeClock()
    const { callText, calls } = stubText({
      reply: (call, index) => {
        // Each call advances the clock so a seat is not in an infinite loop.
        clock.advance(1_000)
        return `第 ${index + 1} 句`
      }
    })
    const result = await discuss({
      // 1.5s: one call per seat before the deadline closes.
      loaded: loaded([A, B], { durationMs: 1_500 }),
      topic: '要不要发',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(calls).toHaveLength(2)
    // Both seats were asked in the same round, without waiting for each other.
    expect(calls[0]!.prompt).not.toContain('## 前序发言')
    expect(calls[1]!.prompt).not.toContain('## 前序发言')
    expect(result.statements).toHaveLength(2)
  })

  it('ends when each seat uses the closing tool', async () => {
    const clock = fakeClock()
    const { callText, calls } = stubText({
      reply: () => {
        clock.advance(1_000)
        return JSON.stringify({ speech: '一句' })
      }
    })
    const result = await discuss({
      loaded: loaded([A, B], { durationMs: 3_000 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    // Each seat closes with its final line.
    expect(calls).toHaveLength(2)
    expect(result.statements).toHaveLength(2)
    expect(new Set(result.statements.map(item => item.seat)).size).toBe(2)
  })

  it('waits for a request already in flight when the deadline passes', async () => {
    const clock = fakeClock()
    const { callText } = stubText({
      reply: () => {
        // The call takes longer than the whole discussion.
        clock.advance(10_000)
        return '迟到的发言'
      }
    })
    const result = await discuss({
      loaded: loaded([A], { durationMs: 3_000 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    // Paid for, so the statement lands even though the time is up.
    expect(result.statements).toHaveLength(1)
    expect(result.statements[0]!.content).toBe('迟到的发言')
  })

  it('puts the pool in front of a seat that comes back for a second line', async () => {
    // The opening turn is simultaneous, so every first line lands on an empty
    // table — that is the nature of a real roundtable, not a visibility filter.
    // What matters is the next turn: a seat that speaks again reads the pool.
    const spoken: string[] = []
    let firstTurn = true
    const { callText } = stubText({
      reply: (call) => {
        // 甲 never yields after its first line, so 乙's second turn happens
        // once 甲's first statement is on the table.
        if (call.system?.includes('阿甲')) {
          return '甲说话了'
        }
        spoken.push(call.prompt)
        firstTurn = false
        return '乙说话了'
      }
    })
    await discuss({
      loaded: loaded([A, B], { durationMs: 10_000 }),
      topic: 'q',
      context: [],
      callText,
      now: fakeClock(undefined, 200).now,
      sleep: async () => {}
    })
    // The opening line of each seat is unprepared, as it should be.
    expect(spoken[0]).not.toContain('## 前序发言')
    expect(firstTurn).toBe(false)
    // Whatever a later turn reads, it reads the whole completed pool — there is
    // no per-seat filter to give it a narrower view.
    for (const prompt of spoken.slice(1)) {
      expect(prompt).toContain('阿甲 · 甲')
    }
  })

  it('sends maxTokens from the seat to the model', async () => {
    const terse = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
  maxTokens: 40
---
甲。
`)
    const clock = fakeClock()
    const { callText, calls } = stubText({
      reply: () => {
        clock.advance(2_000)
        return '一句'
      }
    })
    await discuss({
      loaded: loaded([terse]),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(calls[0]!.maxTokens).toBe(40)
  })

  it('adds up the usage it is given', async () => {
    const clock = fakeClock()
    const { callText } = stubText({
      reply: () => {
        clock.advance(2_000)
        return '一句'
      },
      usage: { input: 100, output: 10 }
    })
    const result = await discuss({
      loaded: loaded([A], { durationMs: 1_000 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(result.usage).toEqual({ input: 100, output: 10 })
  })

  it('records ordinary speech without an envelope', async () => {
    const first = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
---
甲。
`)
    const clock = fakeClock(undefined, 300)
    let turn = 0
    const { callText } = stubText({
      reply: () => `我选第二个候选${++turn}`
    })
    const result = await discuss({
      loaded: loaded([first], { durationMs: 10_000 }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    // Nothing in the record is a JSON envelope: the pool and the release note
    // read the sentence, while `structured` keeps the reply as evidence.
    expect(result.statements.length).toBeGreaterThan(0)
    for (const statement of result.statements) {
      expect(statement.content).not.toContain('"speech"')
      expect(statement.content).toContain('我选第二个候选')
      expect(statement.speech).toBe(statement.content)
      expect(statement.structured).toEqual({ speech: statement.content, finished: false })
    }
  })
})
