import { describe, expect, it } from 'vitest'
import { discuss } from '../src/engine'
import { loaded, seat } from './engine-fixtures'
import { fakeClock, stubText } from './helpers'

describe('discuss', () => {
  it('reads the declared output back from the statements', async () => {
    const host = seat(`---
id: a
role: 主持
identity:
  name: 阿甲
seat:
---
甲。
`)
    const clock = fakeClock(undefined, 300)
    const { callText } = stubText({
      reply: () => JSON.stringify({
        speech: '定了',
        finished: true,
        output: {
          title: '位置该有人',
          content: '固定岗位不固定人'
        }
      })
    })
    const result = await discuss({
      loaded: loaded([host], {
        durationMs: 10_000,
        outputFields: { title: '文章标题', content: '文章正文' }
      }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(result.output).toEqual({
      title: '位置该有人',
      content: '固定岗位不固定人'
    })
  })

  it('reports no output when nobody filled the declared fields', async () => {
    const host = seat(`---
id: a
role: 主持
identity:
  name: 阿甲
seat:
---
甲。
`)
    const { callText } = stubText({
      // Talking about the fields is not filling them: the caller reads fields.
      reply: () => JSON.stringify({ speech: '大家再看看', finished: true })
    })
    const result = await discuss({
      loaded: loaded([host], {
        durationMs: 10_000,
        outputFields: { title: '文章标题', content: '文章正文' }
      }),
      topic: 'q',
      context: [],
      callText,
      now: fakeClock(undefined, 300).now,
      sleep: async () => {}
    })
    expect(result.output).toBeUndefined()
  })

  it('reports no output when the table declares no fields', async () => {
    const host = seat(`---
id: a
role: 主持
identity:
  name: 阿甲
seat:
---
甲。
`)
    const { callText } = stubText({
      reply: () => JSON.stringify({ speech: '说完了', finished: true })
    })
    const result = await discuss({
      loaded: loaded([host], { durationMs: 10_000 }),
      topic: 'q',
      context: [],
      callText,
      now: fakeClock(undefined, 300).now,
      sleep: async () => {}
    })
    expect(result.output).toBeUndefined()
  })

  it('accumulates output per field across statements', async () => {
    // One seat settles the title, a later one adds the body without repeating
    // it: neither statement carries the whole result on its own.
    const a = seat(`---
id: a
role: 甲
identity:
  name: 阿甲
seat:
---
甲。
`)
    const b = seat(`---
id: b
role: 乙
identity:
  name: 阿乙
seat:
---
乙。
`)
    const clock = fakeClock(undefined, 300)
    let turn = 0
    const { callText } = stubText({
      reply: () => {
        turn++
        // The first statement settles the title; the second adds the body
        // without repeating it. Each carries only half of the result.
        return JSON.stringify(turn === 1
          ? {
              speech: '标题就这么定',
              finished: false,
              output: { title: '位置该有人' }
            }
          : {
              speech: '正文这样写',
              finished: true,
              output: { content: '固定岗位不固定人' }
            })
      }
    })
    const result = await discuss({
      loaded: loaded([a, b], {
        durationMs: 10_000,
        outputFields: { title: '文章标题', content: '文章正文' }
      }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    expect(result.output).toEqual({
      title: '位置该有人',
      content: '固定岗位不固定人'
    })
    expect(turn).toBeGreaterThan(1)
  })

  it('takes the newest value when a field is revised', async () => {
    const a = seat(`---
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
      reply: () => {
        turn++
        return JSON.stringify({
          speech: `第${turn}次`,
          finished: false,
          output: { title: `标题${turn}` }
        })
      }
    })
    const result = await discuss({
      loaded: loaded([a], {
        durationMs: 10_000,
        outputFields: { title: '文章标题' }
      }),
      topic: 'q',
      context: [],
      callText,
      now: clock.now,
      sleep: async () => {}
    })
    // A later statement overrides an earlier one for the same key.
    expect(result.output).toEqual({ title: `标题${turn}` })
  })
})
