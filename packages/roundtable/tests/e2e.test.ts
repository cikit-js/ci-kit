import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runRoundtable } from '../src/index'
import { clock, pass, readRun, SEATS, TABLE } from './e2e-fixtures'
import { aiError, cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

describe('runRoundtable', () => {
  it('opens its own question when no topic is given', async () => {
    // The rule file is in every seat's system prompt, so a table can be told what
    // to decide without the caller carrying the question. An empty topic is the
    // same as none: it must not reach the prompt as a blank heading.
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText, calls } = stubText({
      reply: () => pass
    })
    const result = await runRoundtable({ configDir: dir, topic: '', callText })
    expect(result.status).not.toBe('rejected')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0]?.prompt ?? '').not.toContain('## 议题')
  })

  it('writes record.json, record.md and state.json into a directory named by start time', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: () => pass
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: '这篇能不能发',
      brief: '机审刚过',
      context: ['文章正文', '素材'],
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })

    expect(result.runDir).toMatch(/[\\/]\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/)
    expect(result.recordPath).toBe(join(result.runDir, 'record.json'))

    const { record, state, minutes } = await readRun(result.runDir)
    expect(record.schema).toBe(3)
    expect(record.title).toBe('文章审核圆桌')
    expect(record.topic).toBe('这篇能不能发')
    expect(record.brief).toBe('机审刚过')
    expect(record.status).toBe('passed')
    expect(record.attempts).toBe(1)
    expect(record.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
    expect(record.finishedAt).toBeTruthy()
    expect(record.verdict).toEqual({ passed: true, vetoed: [], score: 1 })
    expect(record.statements[0]).toMatchObject({
      seat: 'grom',
      name: '格罗姆',
      role: '门店读者视角',
      status: 'completed',
      content: '',
      speech: '',
      finished: true,
      verdict: 'pass'
    })
    expect(record.usage).toEqual({ input: 0, output: 0 })
    expect(state.schema).toBe(3)
    expect(state.status).toBe('passed')
    expect(state.fingerprint).toMatch(/^sha256:/)
    expect(minutes).toContain('# 文章审核圆桌')
    expect(minutes).toContain('**议题**：这篇能不能发')
    expect(minutes).toContain('**背景**：机审刚过')
    expect(minutes).toContain('**格罗姆 🏪 门店读者视角**')
    expect(minutes).toContain('**缺席**：无')
  })

  it('puts the topic, brief and numbered material in front of every seat', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText, calls } = stubText({
      reply: () => pass
    })
    await runRoundtable({
      configDir: dir,
      topic: '这篇能不能发',
      brief: '刚过机审',
      context: ['文章正文', '素材'],
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    const prompt = calls[0]!.prompt
    expect(prompt).toContain('## 议题\n\n这篇能不能发')
    expect(prompt).toContain('## 背景\n\n刚过机审')
    expect(prompt).toContain('### 材料 1\n\n文章正文')
    expect(prompt).toContain('### 材料 2\n\n素材')
  })

  it('uses the seat persona and offers the closing tool', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText, calls } = stubText({
      reply: () => pass
    })
    await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(calls[0]!.system).toContain('你是格罗姆')
    expect(calls[0]!.system).toContain('格罗姆。')
    expect(calls[0]!.schema).toMatchObject({ type: 'object' })
  })

  it('counts every call it paid for and has no call budget', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'], 'jaina.md': SEATS['jaina.md'] }
    })
    const { callText, calls } = stubText({
      reply: () => pass
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.used).toBe(result.record.statements.length)
    expect(result.used).toBe(calls.length)
    expect(result.record).not.toHaveProperty('budget')
    expect(result.record).not.toHaveProperty('rounds')
  })

  it('reports progress through a callback', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const lines: string[] = []
    const { callText } = stubText({
      reply: () => pass
    })
    await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now,
      onProgress: line => lines.push(line)
    })
    expect(lines.some(line => line.includes('第 1 轮讨论开始'))).toBe(true)
    expect(lines.some(line => line.includes('格罗姆'))).toBe(true)
  })

  it('stamps every statement with when it landed', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: (_call, index) => JSON.stringify({ verdict: 'pass', reason: `第 ${index} 句` })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.record.statements.length).toBeGreaterThan(0)
    for (const statement of result.record.statements) {
      expect(Date.parse(statement.at)).toBeGreaterThan(0)
    }
  })

  it('does not retry a failure that cannot succeed later', async () => {
    const auth = await aiError('auth', false)
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText, calls } = stubText({
      reply: () => auth
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(calls).toHaveLength(1)
    expect(result.status).toBe('rejected')
  })
})
