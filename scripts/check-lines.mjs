import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

const limit = 300
const staged = process.argv.includes('--staged')

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

function isSource(path) {
  return /\.(?:[cm]?[jt]s|[jt]sx|vue)$/i.test(path)
    && !/(?:^|\/)(?:node_modules|dist|coverage|generated|__generated__|build|out)\//.test(path)
    && !/\.generated\./.test(path)
}

const paths = staged
  ? git('diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z')
  : git('ls-files', '--cached', '--others', '--exclude-standard', '-z')

let count = 0
for (const path of paths.split('\0').filter(isSource)) {
  // The working tree may be partially staged or have an unstaged deletion.
  if (!staged && !existsSync(path))
    continue
  const text = staged
    ? git('cat-file', 'blob', `:${path}`)
    : readFileSync(path, 'utf8')
  const lines = text.split(/\r\n?|\n/)
  if (lines.at(-1) === '')
    lines.pop()
  count++
  if (lines.length > limit) {
    console.error(`${path}  ${lines.length} lines (limit ${limit})`)
    process.exitCode = 1
  }
}

console.log(`Checked ${count} ${staged ? 'staged ' : ''}source files`)
