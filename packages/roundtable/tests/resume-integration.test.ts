import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { definePipeline, defineStage, fileStore } from '../../pipeline/src'
import { inspectRoundtable, resumeRoundtable, runRoundtable } from '../src'
import { pass, SEATS, TABLE } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

it('blocks an interrupted seat in a real child process until the exact turn is authorized', async () => {
  const configDir = await makeConfig({
    table: TABLE,
    seats: { 'grom.md': SEATS['grom.md'], 'jaina.md': SEATS['jaina.md'] }
  })
  const outDir = join(configDir, 'out')
  const esno = createRequire(import.meta.url).resolve('esno/esno.js')
  const file = fileURLToPath(new URL('./crash-fixture.ts', import.meta.url))
  const child = spawnSync(process.execPath, [esno, file, configDir, outDir], { timeout: 20000, encoding: 'utf8' })
  expect(child.status, child.stderr).toBe(42)
  const runDir = join(outDir, 'interrupted')
  const state = JSON.parse(await readFile(join(runDir, 'state.json'), 'utf8'))
  expect(state.pool).toHaveLength(1)
  expect(state.usage).toEqual({ input: 10, output: 3 })
  const mock = stubText({
    reply: () => pass
  })
  const options = { configDir, runDir, callText: mock.callText }
  const plan = await inspectRoundtable(options)
  if (plan.status !== 'blocked')
    throw new Error('Expected interrupted turn')
  expect(plan.pending[0]?.turnId).toBeTruthy()
  expect(plan.pending[0]?.seatId).toBe('jaina')
  await expect(resumeRoundtable({
    ...options,
    retryTurns: ['wrong']
  })).rejects.toThrow('Unconfirmed')
  expect(mock.calls).toHaveLength(0)
  const result = await resumeRoundtable({
    ...options,
    retryTurns: [plan.pending[0]!.turnId]
  })
  expect(mock.calls).toHaveLength(1)
  expect(mock.calls[0]?.prompt).toContain('saved')
  expect(result.record.statements.map(s => s.seat)).toEqual(['grom', 'jaina'])
  expect(result.summary.metrics.usageComplete).toBe(false)
}, 30000)

it('reconciles an already finished meeting after the paid stage crashes before checkpointing', async () => {
  const configDir = await makeConfig({
    table: TABLE,
    seats: { 'grom.md': SEATS['grom.md'] }
  })
  const mock = stubText({
    reply: () => pass
  })
  const outDir = join(configDir, 'out')
  const options = {
    configDir,
    outDir,
    context: 'source',
    runId: 'draft',
    callText: mock.callText
  }
  const runDir = join(outDir, options.runId)
  const create = vi.fn(async () => runRoundtable(options))
  const meeting = defineStage({
    name: 'meeting',
    effect: 'paid',
    input: 'source',
    async run() {
      const result = await create()
      if (result.status === 'passed')
        throw new Error('interrupted')
      return result.summary
    },
    async recover() {
      const found = await inspectRoundtable({ ...options, runDir })
      if (found.status === 'completed')
        return { status: 'completed', value: found.summary }
      return { status: 'unknown' }
    }
  })
  const flow = definePipeline({
    name: 'weekly',
    stages: [meeting]
  })
  const settings = {
    store: fileStore(join(configDir, 'store')),
    runId: 'draft'
  }
  await expect(flow.run(settings)).rejects.toThrow('paid-unknown')
  const recovered = await flow.run(settings)
  expect(recovered.get(meeting).status).toBe('passed')
  expect(recovered.report.events[0]?.status).toBe('reconciled')
  expect(recovered.report.usage).toEqual({})
  expect(create).toHaveBeenCalledOnce()
  expect(mock.calls).toHaveLength(1)
  await expect(inspectRoundtable({ ...options, runDir, context: 'changed' })).rejects.toThrow('changed')
  await expect(inspectRoundtable({
    ...options,
    runDir,
    ai: { model: 'changed' }
  })).rejects.toThrow('changed')
  await expect(runRoundtable(options)).rejects.toMatchObject({ code: 'EEXIST' })
})
