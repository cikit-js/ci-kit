import type { Statement } from '../src/prompt'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadRoundtable } from '../src/config'
import { resumeRoundtable, RoundtableConfigError, runRoundtable } from '../src/index'
import { clock, pass, SEATS, TABLE } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

describe('resumeRoundtable', () => {
  it('refuses a directory with no state', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    await expect(resumeRoundtable({
      configDir: dir,
      runDir: join(dir, 'missing')
    })).rejects.toThrow(RoundtableConfigError)
  })

  it('refuses when the rules changed since the run started', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: () => pass
    })
    const first = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })

    await writeFile(join(dir, 'seats', 'grom.md'), SEATS['grom.md'].replace('格罗姆。', '格罗姆，改过。'), 'utf8')
    await expect(resumeRoundtable({ configDir: dir, runDir: first.runDir }))
      .rejects
      .toThrow(/Rules changed/)
  })

  it('re-renders a finished run without paying for it again', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const first = stubText({
      reply: () => pass
    })
    const done = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText: first.callText,
      now: clock().now
    })
    expect(first.calls.length).toBeGreaterThan(0)

    const second = stubText({
      reply: () => '不该被调用'
    })
    const resumed = await resumeRoundtable({
      configDir: dir,
      runDir: done.runDir,
      callText: second.callText,
      now: clock().now
    })
    expect(second.calls).toHaveLength(0)
    expect(resumed.status).toBe('passed')
    expect(resumed.used).toBe(done.used)
    expect(resumed.record.statements).toEqual(done.record.statements)
  })

  it('continues from the pool already on disk, keeping what was said', async () => {
    const time = clock()
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: () => pass
    })
    const done = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: time.now
    })

    // Simulate a crash: marked running, one line already on the table.
    const statePath = join(done.runDir, 'state.json')
    const state = JSON.parse(await readFile(statePath, 'utf8'))
    const kept: Statement = {
      seat: 'grom',
      name: '格罗姆',
      role: '门店读者视角',
      at: new Date(time.now()).toISOString(),
      status: 'completed',
      content: '这篇文章说的是我遇到的问题',
      verdict: 'pass'
    }
    state.status = 'running'
    state.pool = [kept]
    state.attempts = [
      {
        attempt: 1,
        startedAt: state.startedAt,
        statements: [kept]
      }
    ]
    state.usage = { input: 0, output: 0 }
    await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8')

    const second = stubText({
      reply: () => pass
    })
    const resumed = await resumeRoundtable({
      configDir: dir,
      runDir: done.runDir,
      callText: second.callText,
      now: time.now
    })
    expect(resumed.status).toBe('passed')
    expect(resumed.record.statements[0]!.content).toBe('这篇文章说的是我遇到的问题')
    // The kept line survives and the resumed seat speaks on top of it. One new
    // statement is the expected shape here: a single seat has nobody to answer,
    // so the meeting ends after its line instead of looping to the deadline.
    expect(resumed.record.statements.length).toBe(2)
    // The resumed seat was asked with the kept line on the table.
    expect(second.calls[0]!.prompt).toContain('这篇文章说的是我遇到的问题')
  })

  it('drops straight to the verdict when the remaining time is gone', async () => {
    const time = clock()
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const { callText } = stubText({
      reply: () => pass
    })
    const done = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: time.now
    })

    const statePath = join(done.runDir, 'state.json')
    const state = JSON.parse(await readFile(statePath, 'utf8'))
    const kept: Statement = {
      seat: 'grom',
      name: '格罗姆',
      role: '门店读者视角',
      at: new Date(time.now()).toISOString(),
      status: 'completed',
      content: '',
      speech: '',
      finished: true,
      verdict: 'pass'
    }
    state.status = 'running'
    // Let the saved attempt expire on the same clock that started it.
    const { table } = await loadRoundtable({ configDir: dir })
    time.advance(table.durationMs)
    state.pool = [kept]
    state.attempts = [
      {
        attempt: 1,
        startedAt: state.startedAt,
        statements: [kept]
      }
    ]
    await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8')

    const second = stubText({
      reply: () => '不该被调用'
    })
    const lines: string[] = []
    const resumed = await resumeRoundtable({
      configDir: dir,
      runDir: done.runDir,
      callText: second.callText,
      now: time.now,
      onProgress: line => lines.push(line)
    })
    expect(second.calls).toHaveLength(0)
    expect(lines.some(line => line.includes('剩余时间为 0'))).toBe(true)
    expect(resumed.status).toBe('passed')
  })

  it('treats a run left in failed state as finished', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'grom.md': SEATS['grom.md'] }
    })
    const loaded = await loadRoundtable({ configDir: dir })
    const runDir = join(dir, 'out', '2026-11-06T08-00-00')
    await mkdir(runDir, { recursive: true })
    await writeFile(join(runDir, 'state.json'), JSON.stringify({
      schema: 2,
      runId: '2026-11-06T08-00-00',
      status: 'failed',
      attempt: 1,
      startedAt: '2026-11-06T08:00:00+08:00',
      finishedAt: '2026-11-06T08:00:05+08:00',
      topic: 'q',
      context: [],
      pool: [],
      attempts: [],
      usage: { input: 0, output: 0 },
      fingerprint: loaded.fingerprint,
      error: 'connection lost'
    }, null, 2), 'utf8')

    const second = stubText({
      reply: () => '不该被调用'
    })
    const resumed = await resumeRoundtable({ configDir: dir, runDir, callText: second.callText })
    expect(second.calls).toHaveLength(0)
    expect(resumed.status).toBe('failed')
    expect(resumed.record.error).toBe('connection lost')
  })
})
