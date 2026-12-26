import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runRoundtable } from '../src/index'
import { clock, readRun, seatReplies, SEATS, TABLE } from './e2e-fixtures'
import { aiError, cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

describe('runRoundtable decisions', () => {
  it('decides with the weighted votes, not with the prose', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: {
        'grom.md': SEATS['grom.md'],
        'jaina.md': SEATS['jaina.md'],
        'uther.md': SEATS['uther.md']
      }
    })
    // 吉安娜 passes, 乌瑟尔 rejects with a reason, 格罗姆 passes by default: 2/3
    // of the weight, but the veto decides regardless of the arithmetic.
    const { callText } = stubText({
      reply: seatReplies({
        '乌瑟尔。': JSON.stringify({ verdict: 'reject', reason: '这句话会被截图传播' })
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.status).toBe('rejected')
    expect(result.record.verdict.score).toBeCloseTo(2 / 3)
    expect(result.record.verdict.vetoed).toEqual(['uther'])
    // The human-readable minutes name the seat that blocked it, not its id.
    const vetoedRun = await readRun(result.runDir)
    expect(vetoedRun.minutes).toContain('**结论**：未通过（通过率')
    expect(vetoedRun.minutes).toContain('乌瑟尔否决')
  })

  it('opens another discussion for onVeto revise just as for re-propose', async () => {
    const dir = await makeConfig({
      table: TABLE
        .replace('onVeto: re-propose', 'onVeto: revise')
        .replace('durationMs: 60000', 'durationMs: 2000'),
      seats: { 'grom.md': SEATS['grom.md'], 'uther.md': SEATS['uther.md'] }
    })
    const { callText, calls } = stubText({
      reply: seatReplies({
        '乌瑟尔。': JSON.stringify({ verdict: 'reject', reason: '方向对但做法不对' })
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.record.attempts).toBe(2)
    const secondRound = calls.filter(call => call.prompt.includes('## 上一轮的否决理由'))
    expect(secondRound.length).toBeGreaterThan(0)
    expect(secondRound[0]!.prompt).toContain('方向对但做法不对')
  })

  it('aborts immediately when onVeto is abort and the table is vetoed', async () => {
    const dir = await makeConfig({
      table: TABLE.replace('onVeto: re-propose', 'onVeto: abort'),
      seats: { 'grom.md': SEATS['grom.md'], 'uther.md': SEATS['uther.md'] }
    })
    const { callText } = stubText({
      reply: seatReplies({
        '乌瑟尔。': JSON.stringify({ verdict: 'reject', reason: '承诺效果不能发' })
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.status).toBe('aborted')
    expect(result.record.attempts).toBe(1)
    expect(result.record.verdict.vetoed).toEqual(['uther'])
    expect(result.record.error).toContain('onVeto: abort')
  })

  it('opens a second discussion with the veto reasons on the table', async () => {
    // A veto is what carries forward: a plain rejection is a vote, not a reason
    // the next round must open with.
    const dir = await makeConfig({
      table: TABLE.replace('durationMs: 60000', 'durationMs: 2000'),
      seats: { 'grom.md': SEATS['grom.md'], 'uther.md': SEATS['uther.md'] }
    })
    const { callText, calls } = stubText({
      reply: seatReplies({
        '乌瑟尔。': JSON.stringify({ verdict: 'reject', reason: '还没给出第一步' })
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.record.attempts).toBe(2)
    // The second discussion opens by being told why the first one did not pass.
    const secondRound = calls.filter(call => call.prompt.includes('## 上一轮的否决理由'))
    expect(secondRound.length).toBeGreaterThan(0)
    expect(secondRound[0]!.prompt).toContain('还没给出第一步')
  })

  it('reports rejected once maxAttempts is used up', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: () => JSON.stringify({ verdict: 'reject', reason: '还是不行' })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.status).toBe('rejected')
    expect(result.record.attempts).toBe(2)
  })

  it('aborts the meeting when a seat with fallback: abort fails', async () => {
    const seats = {
      'grom.md': SEATS['grom.md'].replace('seat:\n', 'seat:\n  fallback: abort\n')
    }
    const dir = await makeConfig({ table: TABLE, seats })
    const { callText } = stubText({
      reply: () => new Error('凭证过期')
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    expect(result.status).toBe('aborted')
    expect(result.record.error).toContain('凭证过期')
    expect(result.record.statements[0]!.status).toBe('failed')
  })

  it('skips a failing seat and records it as absent, not as a vote', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: {
        'grom.md': SEATS['grom.md'],
        'medivh.md': SEATS['medivh.md']
      }
    })
    const { callText } = stubText({
      reply: seatReplies({
        '麦迪文。': () => aiError('network', true)
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    // 格罗姆 passed; 麦迪文's absence does not drag the ratio to 0.
    expect(result.status).toBe('passed')
    expect(result.record.verdict.score).toBe(1)
    const failed = result.record.statements.filter(item => item.status === 'failed')
    expect(failed.map(item => item.seat)).toEqual(['medivh'])
    expect(result.record.statements.some(item => item.seat === 'medivh' && item.verdict !== undefined)).toBe(false)
  })

  it('marks a veto without a reason as invalid-veto and does not count it', async () => {
    // One discussion only: every seat speaks once, so the recorded statement is
    // the one whose status the veto rule is about.
    const dir = await makeConfig({
      table: TABLE
        .replace('durationMs: 60000', 'durationMs: 2000')
        .replace('maxAttempts: 2', 'maxAttempts: 1'),
      seats: {
        'grom.md': SEATS['grom.md'],
        'uther.md': SEATS['uther.md']
      }
    })
    const { callText } = stubText({
      reply: seatReplies({
        '乌瑟尔。': JSON.stringify({ verdict: 'reject' })
      })
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    const fromUther = result.record.statements.filter(item => item.seat === 'uther')
    expect(fromUther.length).toBeGreaterThan(0)
    // Every veto with no reason on record is marked, and none of them counts.
    expect(fromUther.every(item => item.status === 'invalid-veto')).toBe(true)
    expect(result.record.verdict.vetoed).toEqual([])
    const { minutes } = await readRun(result.runDir)
    expect(minutes).toContain('被忽略的否决')
  })
})
