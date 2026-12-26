import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import pkg from '../package.json'

function cli(name: string, ...args: string[]) {
  const path = fileURLToPath(new URL(`../../${name}/dist/cli.mjs`, import.meta.url))
  return spawnSync(process.execPath, [path, ...args], { encoding: 'utf8', timeout: 10000 })
}

it('keeps the global version flag and the release version argument separate', () => {
  expect(cli('ci-kit', '--version').stdout).toContain(pkg.version)
  expect(cli('ci-kit', 'release-next', '--version', '1.2.3', '--channel', 'production', '--bump', 'minor').stdout.trim()).toBe('v1.3.0')
  expect(cli('ci-kit', 'release-next', '--version', '1.2.3', '--tags', 'v1.2.3-beta.2').stdout.trim()).toBe('v1.2.3-beta.3')
})

it('fails invalid commands and arguments with concise diagnostics', () => {
  for (const result of [
    cli('ci-kit', 'release-next', '--version', '1.2.3', '--channel', 'other'),
    cli('ci-kit', 'release-next', '--version', '1.2.3', '--bump', 'other'),
    cli('ci-kit', 'release-next', '--version', 'bad'),
    cli('changelog', '--max', 'invalid'),
    cli('roundtable', 'unknown'),
    cli('ai', 'text', '--var', 'bad'),
    cli('ai', 'unknown')
  ]) {
    expect(result.status).toBeGreaterThan(0)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    expect(result.stdout).toBe('')
  }
}, 20000)

it('substitutes repeated CLI variables without losing embedded equals', () => {
  const preload = `
    globalThis.fetch = async (_, init) => {
      const message = JSON.parse(init.body).messages.at(-1)
      return Response.json({ choices: [{ message: { content: message.content }, finish_reason: 'stop' }] })
    }
  `
  const path = fileURLToPath(new URL('../../ai/dist/cli.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [
    '--import',
    `data:text/javascript,${encodeURIComponent(preload)}`,
    path,
    'text',
    '--prompt',
    '{{first}} {{second}}',
    '--var',
    'first=key=value',
    '--var',
    'second=done'
  ], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, AI_API_KEY: 'fixture', AI_TEXT_PROVIDER: 'openai' }
  })
  expect(result.stderr).toBe('')
  expect(result.stdout.trim()).toBe('key=value done')
})

it('accepts the original positional changelog path and the documented --out flag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-cli-'))
  try {
    const a = join(dir, 'a.md')
    const b = join(dir, 'b.md')
    expect(cli('changelog', a, '--from', 'HEAD').status).toBe(0)
    expect(cli('changelog', '--from', 'HEAD', '--out', b).status).toBe(0)
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
