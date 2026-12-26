import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resumeRoundtable, runRoundtable } from '../src'
import { pass, SEATS, TABLE } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

it('saves completed statements and their usage before reporting progress while another seat waits', async () => {
  const configDir = await makeConfig({
    table: TABLE,
    seats: { 'grom.md': SEATS['grom.md'], 'jaina.md': SEATS['jaina.md'] }
  })
  const outDir = join(configDir, 'out')
  const gate = Promise.withResolvers<string>()
  const landed = Promise.withResolvers<void>()
  const model = stubText({
    reply: (_, index) => index === 0
      ? JSON.stringify({ speech: 'saved', verdict: 'pass' })
      : gate.promise,
    usage: { input: 10, output: 3 }
  })
  const running = runRoundtable({
    configDir,
    outDir,
    callText: model.callText,
    onProgress(line) {
      if (line.includes('completed'))
        landed.resolve()
    }
  })
  await Promise.race([landed.promise, running])
  const runDir = join(outDir, (await readdir(outDir))[0]!)
  const file = join(runDir, 'state.json')
  const snapshot = JSON.parse(await readFile(file, 'utf8'))
  gate.resolve(pass)
  const result = await running
  expect(snapshot.pool).toEqual([
    expect.objectContaining({ speech: 'saved', finished: true })
  ])
  expect(snapshot.attempts[0].statements).toEqual(snapshot.pool)
  expect(snapshot.usage).toEqual({ input: 10, output: 3 })
  expect(result.record.usage).toEqual({ input: 20, output: 6 })

  // Simulate an interruption after both closing lines were saved but before judging.
  const state = JSON.parse(await readFile(file, 'utf8'))
  state.status = 'running'
  await writeFile(file, JSON.stringify(state))
  const replay = stubText({
    reply: () => pass
  })
  const resumed = await resumeRoundtable({ configDir, runDir, callText: replay.callText })
  expect(replay.calls).toHaveLength(0)
  expect(resumed.record.usage).toEqual(result.record.usage)
  expect(resumed.record.statements).toEqual(result.record.statements)
})
