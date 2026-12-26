import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const command = fileURLToPath(new URL('../check-lines.mjs', import.meta.url))

it('counts comments and empty lines and reads the exact version staged for commit', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ci-kit-lines-'))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const run = (...args: string[]) => spawnSync(process.execPath, [command, ...args], { cwd, env, encoding: 'utf8' })
  try {
    execFileSync('git', ['init', '--quiet'], { cwd, env })
    const path = 'example test.ts'
    const source = '// comment\r\n\r\n'.repeat(150)
    writeFileSync(join(cwd, path), source)
    mkdirSync(join(cwd, 'dist'))
    writeFileSync(join(cwd, 'dist', 'index.mjs'), source.repeat(2))
    writeFileSync(join(cwd, 'types.generated.ts'), source.repeat(2))
    expect(run().status).toBe(0)

    writeFileSync(join(cwd, path), `${source}export {}`)
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('example test.ts  301 lines')
    execFileSync('git', [
      '-c',
      'core.autocrlf=false',
      'add',
      '--',
      path
    ], { cwd, env })
    writeFileSync(join(cwd, path), source)
    expect(run().status).toBe(0)
    const staged = run('--staged')
    expect(staged.status).toBe(1)
    expect(staged.stderr).toContain('301 lines')
    execFileSync('git', [
      '-c',
      'core.autocrlf=false',
      'add',
      '--',
      path
    ], { cwd, env })
    writeFileSync(join(cwd, path), source.repeat(2))
    expect(run('--staged').status).toBe(0)
  }
  finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 15000)
