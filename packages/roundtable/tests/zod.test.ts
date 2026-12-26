import { join } from 'node:path'
import { afterEach, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { inspectTypedRoundtable, resumeTypedRoundtable, runTypedRoundtable } from '../src/zod'
import { SEATS } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

const schema = z.strictObject({
  id: z.string().regex(/^C\d+$/),
  heading: z.string().min(2),
  points: z.array(z.number().int()).min(2)
})

async function open(output: unknown) {
  const configDir = await makeConfig({
    table: '---\nmode: proposal\nmaxAttempts: 1\n---',
    seats: { 'reader.md': SEATS['grom.md'] }
  })
  const mock = stubText({
    reply: () => JSON.stringify({ output })
  })
  const result = await runTypedRoundtable({
    schema,
    configDir,
    outDir: join(configDir, 'out'),
    callText: mock.callText
  })
  return { configDir, result, mock }
}

it('passes a typed submission schema to the tool and revalidates restored records', async () => {
  const output = {
    id: 'C1',
    heading: 'draft',
    points: [1, 2]
  }
  const { configDir, result, mock } = await open(output)
  expectTypeOf(result.output).toEqualTypeOf<z.output<typeof schema> | undefined>()
  expect(result.status).toBe('passed')
  expect(result.output).toEqual(output)
  expect(result.summary.submittedBy?.seatId).toBe('grom')
  expect(mock.calls[0]?.schema).toMatchObject({
    properties: {
      output: {
        properties: {
          points: { type: 'array' }
        }
      }
    }
  })
  const options = {
    configDir,
    schema,
    runDir: result.runDir,
    callText: mock.callText
  }
  expect(await inspectTypedRoundtable(options)).toMatchObject({ status: 'completed', output })
  expect((await resumeTypedRoundtable(options)).output).toEqual(output)
  expect(mock.calls).toHaveLength(1)
})

it('rejects incomplete or invalid fields locally without generating an extra reply', async () => {
  const { result, mock } = await open({
    id: 'other',
    heading: '',
    points: [1]
  })
  expect(result.status).toBe('rejected')
  expect(result.output).toBeUndefined()
  expect(result.summary.failures[0]?.reason).toBe('invalid-proposal')
  expect(mock.calls).toHaveLength(1)
})
