import type { RoundtableEvent, SeatCallContext } from '../src'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { extractConversation, extractFailures, extractOutput, loadRoundtable, resumeRoundtable, runRoundtable } from '../src'
import { SEATS } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

function config(body: string, seats: Record<string, string> = { 'grom.md': SEATS['grom.md'], 'jaina.md': SEATS['jaina.md'] }) {
  return makeConfig({ table: `---\ndurationMs: 12000\nmaxAttempts: 1\n${body}\n---`, seats })
}

const conversation = `mode: conversation
discussion:
  opening:
    seat: jaina
    timeoutMs: 300
  speaking:
    minStatements: 2
    maxStatements: 3
    first: opinion
    subsequent: respond
    closing: summary`

it('persists the designated opening before others speak and counts valid lines per seat', async () => {
  const configDir = await config(conversation)
  const calls: Array<{ context: SeatCallContext, prompt: string, tool: boolean }> = []
  const events: RoundtableEvent[] = []
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    async callText(request, context) {
      calls.push({ context, prompt: request.prompt, tool: !!request.terminalTool })
      const value = context.isOpening
        ? 'opening-line'
        : `${context.seatId} private line`
      return { value, provider: 'test', model: 'stub' }
    },
    onEvent: event => events.push(event)
  })
  expect(calls[0]?.context).toMatchObject({ seatId: 'jaina', isOpening: true })
  expect(calls.find(c => c.context.seatId === 'grom')?.prompt).toContain('opening-line')
  for (const id of ['grom', 'jaina']) {
    const turns = calls.filter(c => c.context.seatId === id)
    expect(turns.map(c => c.tool)).toEqual([false, false, true])
    expect(turns[0]?.prompt).toContain('opinion')
    expect(turns[1]?.prompt).toContain('respond')
    expect(turns[2]?.prompt).toContain('summary')
  }
  expect(result.summary.metrics.statements).toBe(6)
  expect(result.summary.seats.every(s => s.reason === 'limit')).toBe(true)
  expect(result.summary.conversation[0]?.id).toBe('1-1')
  expect(result.summary.conversation).toEqual(extractConversation(result.record))
  expect(events.at(-1)?.type).toBe('meeting.completed')
  expect(events.map(e => e.sequence)).toEqual(events.map((_, i) => i + 1))
  expect(JSON.stringify(events)).not.toContain('private line')
  const count = events.length
  await resumeRoundtable({
    configDir,
    runDir: result.runDir,
    onEvent: event => events.push(event)
  })
  expect(events).toHaveLength(count)
})

it('preserves millisecond duration on resume without changing public timestamps', async () => {
  const configDir = await config('mode: conversation', { 'grom.md': SEATS['grom.md'] })
  let time = Date.parse('2026-11-06T08:00:00.970+08:00')
  const now = () => time
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    now,
    callText: stubText({
      reply() {
        time += 75
        return JSON.stringify({ speech: 'ok' })
      }
    }).callText
  })
  expect(result.record.startedAt).not.toContain('.')
  expect(result.record.finishedAt).not.toContain('.')
  expect(result.summary.metrics.durationMs).toBe(75)
  time += 3000
  const restored = await resumeRoundtable({ configDir, runDir: result.runDir, now })
  expect(restored.summary.metrics.durationMs).toBe(75)
})

it('releases the room after an opening timeout and ignores the late reply', async () => {
  const configDir = await config(conversation.replace('300', '5'))
  const gate = Promise.withResolvers<void>()
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    async callText(_, turn) {
      if (turn.isOpening)
        await gate.promise
      gate.resolve()
      return {
        value: turn.isOpening ? 'late' : 'live',
        provider: 'test',
        model: 'stub'
      }
    }
  })
  expect(extractFailures(result.record)[0]?.reason).toBe('opening-timeout')
  expect(result.summary.conversation.map(s => s.content)).toEqual(['live', 'live', 'live'])
})

it('respects per-seat limits and excludes empty content from the minimum', async () => {
  const configDir = await config(conversation, {
    'jaina.md': SEATS['jaina.md'].replace('seat:', 'seat:\n  minStatements: 1\n  maxStatements: 1'),
    'grom.md': SEATS['grom.md']
  })
  const turns: number[] = []
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    async callText(request, ctx) {
      if (ctx.seatId === 'grom') {
        turns.push(ctx.statementCount)
        expect(Boolean(request.terminalTool)).toBe(ctx.statementCount >= 2)
      }
      return {
        value: ctx.seatId === 'grom' && turns.length === 1
          ? '  '
          : 'ok',
        provider: 'test',
        model: 'fake'
      }
    }
  })
  expect(result.summary.seats.find(s => s.seatId === 'jaina')?.statements).toBe(1)
  expect(turns.slice(0, 2)).toEqual([0, 0])
})

it('aborts when a required opening has no speech', async () => {
  const configDir = await config(conversation.replace('seat: jaina', 'seat: jaina\n    fallback: abort'))
  const mock = stubText({
    reply: () => ''
  })
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    callText: mock.callText
  })
  expect(result.status).toBe('aborted')
  expect(mock.calls).toHaveLength(1)
})

it('saves the opening abort before notifying listeners and never reopens on resume', async () => {
  const configDir = await config(conversation.replace('seat: jaina', 'seat: jaina\n    fallback: abort'))
  const outDir = join(configDir, 'out')
  const path = join(outDir, 'required', 'state.json')
  let snapshot = ''
  const mock = stubText({
    reply: () => ''
  })
  await runRoundtable({
    configDir,
    outDir,
    runId: 'required',
    callText: mock.callText,
    onProgress(line) {
      if (line.includes('completed'))
        snapshot = readFileSync(path, 'utf8')
    }
  })
  expect(JSON.parse(snapshot).status).toBe('running')
  writeFileSync(path, snapshot)
  const recovered = await resumeRoundtable({
    configDir,
    runDir: join(outDir, 'required'),
    callText: mock.callText
  })
  expect(recovered.status).toBe('aborted')
  expect(recovered.summary.reason).toBe('seat-failed')
  expect(mock.calls).toHaveLength(1)
})

it('lets an optional opening fail even when the seat would abort a normal turn', async () => {
  const configDir = await config(conversation, {
    'jaina.md': SEATS['jaina.md'].replace('seat:', 'seat:\n  fallback: abort'),
    'grom.md': SEATS['grom.md']
  })
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    async callText(_, turn) {
      if (turn.isOpening)
        throw new Error('unavailable')
      return { value: 'live', provider: 'test', model: 'stub' }
    }
  })
  expect(result.status).toBe('passed')
  expect(result.summary.conversation[0]?.seatId).toBe('grom')
})

it('keeps two incomplete proposals separate unless merging is requested', async () => {
  async function propose(strategy: string, whole = false) {
    const configDir = await config(`mode: proposal
output:
  strategy: ${strategy}
  fields:
    id: subject
    title: title`)
    const mock = stubText({
      reply: (_, i) => JSON.stringify({
        output: i
          ? { title: 'B' }
          : whole
            ? { id: 'a', title: 'A' }
            : { id: 'a' }
      })
    })
    return runRoundtable({
      configDir,
      outDir: join(configDir, 'out'),
      callText: mock.callText
    })
  }
  const single = await propose('single')
  expect(single.status).toBe('rejected')
  expect(extractOutput(single.record)).toBeUndefined()
  expect((await propose('merge')).summary.output).toEqual({ id: 'a', title: 'B' })
  const complete = await propose('single', true)
  expect(complete.summary.output).toEqual({ id: 'a', title: 'A' })
  expect(complete.summary.submittedBy).toMatchObject({ statementId: '1-1' })
})

it('requires votes for explicit review mode and preserves legacy transcript fallback', async () => {
  const configDir = await config('mode: review')
  const mock = stubText({
    reply: () => JSON.stringify({ speech: 'text only' })
  })
  const result = await runRoundtable({
    configDir,
    outDir: join(configDir, 'out'),
    callText: mock.callText
  })
  expect(result.status).toBe('rejected')
  const record = {
    ...result.record,
    schema: 2,
    statements: [
      { ...result.record.statements[0]!, speech: undefined, content: '{"speech":"old"}' }
    ]
  }
  expect(extractConversation(record)[0]?.content).toBe('old')
})

it.each([
  'mode: bad',
  'mode: proposal',
  conversation.replace('seat: jaina', 'seat: missing'),
  conversation.replace('minStatements: 2', 'minStatements: 4')
])('rejects invalid configuration %s', async (body) => {
  await expect(loadRoundtable({ configDir: await config(body) })).rejects.toThrow()
})
