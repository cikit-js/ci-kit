import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { buildVerdictSchema, checkRoundtable, renderSeatSystemPrompt } from '../src'
import { writeExample } from '../src/example'
import { cleanupScratch, makeScratch } from './helpers'

afterEach(cleanupScratch)

it('generates a valid four-seat change review without editorial policy', async () => {
  const configDir = await makeScratch()
  const files = await writeExample(configDir)
  expect(files).toHaveLength(5)
  const { table, byId } = await checkRoundtable({ configDir })
  expect(table.mode).toBe('review')
  expect([
    ...byId.keys()
  ]).toEqual([
    'behavior',
    'compatibility',
    'recovery',
    'tests'
  ])
  expect([
    ...byId.values()
  ].filter(seat => seat.seat.canVeto)).toHaveLength(1)
  for (const seat of byId.values())
    expect(renderSeatSystemPrompt(seat, table.body)).not.toMatch(/餐饮|文章|公众号|作者|退稿|店长/)
  expect(JSON.stringify(buildVerdictSchema())).not.toMatch(/作者|文章|发布|公众号/)
  expect(buildVerdictSchema({ custom: '项目字段' }).properties.output?.properties?.custom.description).toBe('项目字段')
})

it('protects edited files and resets a previous example without duplicating seats', async () => {
  const configDir = await makeScratch()
  const [table, first] = await writeExample(configDir)
  const prior = join(configDir, 'seats', '01-medivh.md')
  await rename(first, prior)
  await writeFile(prior, 'custom')
  await expect(writeExample(configDir)).rejects.toThrow('already exists')
  expect(await readFile(prior, 'utf8')).toBe('custom')
  expect(await readFile(table, 'utf8')).toContain('mode: review')
  await writeExample(configDir, true)
  const { byId } = await checkRoundtable({ configDir })
  expect(byId.size).toBe(4)
  expect(byId.has('behavior')).toBe(true)
})
