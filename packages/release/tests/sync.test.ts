import { expect, it, vi } from 'vitest'
import { replaceSection, syncRelease } from '../src'

const section = {
  prefix: '<!-- own:',
  start: '<!-- own:v1 -->',
  end: '<!-- end -->',
  content: 'new',
  append: true
}
const target = {
  commit: 'a'.repeat(40),
  tagName: 'v1'
}
const change = { ...target, section }

it('preserves exact surrounding bytes including CRLF', () => {
  const body = ` manual  \r\n${section.start}old${section.end}  tail\n`
  const updated = replaceSection(body, section)!
  expect(updated).toBe(body.replace('old', '\nnew\n'))
  expect(replaceSection(updated, section)).toBe(updated)
})

it.each([
  section.start,
  section.end,
  section.start.repeat(2) + section.end,
  section.start + section.end.repeat(2),
  `<!-- own:v2 -->${section.end}`,
  section.end + section.start
])('rejects ambiguous markers %s', (body) => {
  expect(replaceSection(body, section)).toBeUndefined()
})

it('blocks foreign content and moved tags before changing anything', async () => {
  const write = vi.fn()
  const read = vi.fn(async () => ({
    commit: target.commit,
    release: { tagName: 'v1', body: 'manual', value: 1 }
  }))
  expect(await syncRelease({
    ...target,
    body: 'owned',
    owns: s => s === 'owned'
  }, { read, write })).toEqual({ status: 'conflict' })
  expect(await syncRelease({
    ...change,
    commit: 'b'.repeat(40)
  }, { read, write })).toEqual({ status: 'conflict' })
  expect(write).not.toHaveBeenCalled()
})

it('does not repeat an unconfirmed write or return a false receipt', async () => {
  const write = vi.fn(async () => {
    throw new Error('timeout')
  })
  const read = async () => ({ commit: target.commit, release: null })
  expect(await syncRelease(change, { read, write })).toEqual({ status: 'unknown' })
  expect(write).toHaveBeenCalledTimes(1)
  expect(await syncRelease(change, { read })).toEqual({ status: 'unknown' })
})
