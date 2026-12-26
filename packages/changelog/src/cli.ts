#!/usr/bin/env node

import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { cac } from 'cac'
import pkg from '../package.json'
import { collectCommits, renderChangelog } from './index'

const cli = cac('ci-kit-changelog')

cli
  .command('[out]', 'Generate grouped release notes from git history')
  .option('--from <tag>', 'Previous tag (exclusive)')
  .option('--to <tag>', 'Target tag (inclusive, defaults to HEAD)')
  .option('--out <path>', 'Write the changelog to a file')
  .option('--max <n>', 'Max items per section', { default: 10 })
  .action((positional: string | undefined, options: { from?: string, to?: string, max?: number, out?: string }) => {
    const out = options.out ?? positional
    const maxPerSection = Number(options.max ?? 10)
    if (!Number.isSafeInteger(maxPerSection) || maxPerSection < 1)
      throw new Error('--max must be a positive integer')
    if (positional && options.out && positional !== options.out)
      throw new Error('Specify only one output path')
    const commits = collectCommits({ from: options.from, to: options.to })
    const markdown = renderChangelog(commits, { maxPerSection })
    if (out) {
      writeFileSync(out, `${markdown}\n`, 'utf8')
      process.stdout.write(`Wrote ${out} (${commits.length} commits scanned)\n`)
    }
    else {
      process.stdout.write(`${markdown}\n`)
    }
  })

cli.help()
cli.version(pkg.version)
try {
  cli.parse()
}
catch (error) {
  const message = error instanceof Error
    ? error.message.split('\n')[0]
    : 'Command failed'
  process.stderr.write(`ci-kit-changelog: ${message}\n`)
  process.exitCode = 1
}
