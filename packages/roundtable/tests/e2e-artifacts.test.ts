import type { Statement } from '../src/prompt'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runRoundtable } from '../src/index'
import { clock, TABLE } from './e2e-fixtures'
import { cleanupScratch, makeConfig, stubText } from './helpers'

afterEach(cleanupScratch)

describe('artifacts', () => {
  /** A writing seat: plain text output, so a long draft is a statement, not a vote. */
  const WRITER = `---
id: writer
role: 作者
identity:
  name: 执笔
---
执笔。
`

  it('writes an oversized statement to its own file and references it', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'writer.md': WRITER }
    })
    const long = '长'.repeat(9_000)
    const { callText } = stubText({
      reply: () => long
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })

    const statement = result.record.statements.find((item: Statement) => item.seat === 'writer')!
    expect(statement.artifacts).toHaveLength(1)
    const artifact = statement.artifacts![0]!
    // Forward slashes, relative to the run directory, per the contract. The attempt
    // number is in the name so a retry never overwrites the previous draft.
    expect(artifact.path).toMatch(/^artifacts\/attempt-\d+-writer-\d+\.md$/)
    const saved = await readFile(join(result.runDir, artifact.path), 'utf8')
    expect(saved).toBe(long)
    expect(artifact.bytes).toBe(new TextEncoder().encode(long).byteLength)
  })

  it('keeps a short statement inline', async () => {
    const dir = await makeConfig({
      table: TABLE,
      seats: { 'writer.md': WRITER }
    })
    const { callText } = stubText({
      reply: () => '短内容'
    })
    const result = await runRoundtable({
      configDir: dir,
      topic: 'q',
      outDir: join(dir, 'out'),
      callText,
      now: clock().now
    })
    const statement = result.record.statements[0]!
    expect(statement.artifacts).toBeUndefined()
    expect(statement.content).toBe('短内容')
  })
})
