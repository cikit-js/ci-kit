#!/usr/bin/env node

import { resolve } from 'node:path'
import process from 'node:process'
import { cac } from 'cac'
import pkg from '../package.json'
import { collectContext } from './cli-context'
import { CHECK_FLAGS, INIT_FLAGS, rejectUnknown, RUN_FLAGS, single, UsageError } from './cli-options'
import { formatElapsed, summarize } from './cli-output'
import { writeExample } from './example'
import { defaultOutDir, loadRoundtable, resumeRoundtable, RoundtableConfigError, runRoundtable } from './index'

const DEFAULT_CONFIG = '.ci-kit/roundtable'
const EXIT_CONFIG = 2
const EXIT_REJECTED = 1
const EXIT_PASSED = 0

const cli = cac('ci-kit-roundtable')

/**
 * One log-safe line for anything that stopped the command before a result
 * existed. Business failure never lands here; it is a status, not a throw.
 */
function fail(error: unknown): never {
  const message = error instanceof Error
    ? error.message
    : String(error)
  const prefix = error instanceof RoundtableConfigError
    ? 'config'
    : 'error'
  process.stderr.write(`ci-kit-roundtable: ${prefix}: ${message}\n`)
  process.exitCode = EXIT_CONFIG
  return undefined as never
}

cli
  .command('run', 'Hold one meeting: all seats talk at once, then the program judges')
  .option('--config <dir>', 'Roundtable directory', { default: DEFAULT_CONFIG })
  .option('--topic <text>', 'What this meeting must answer; omit to let the seats open it')
  .option('--brief <text>', 'Why the meeting is being held')
  .option('--context <text>', 'One material for the table; repeatable')
  .option('--context-file <path>', 'Read one material from a file; repeatable')
  .option('--out <dir>', 'Directory for run folders', {
    default: defaultOutDir()
  })
  .option('--resume <run-dir>', 'Continue an interrupted run from its state.json')
  .action(async (options: Record<string, string | string[] | undefined>) => {
    try {
      rejectUnknown('run', options, RUN_FLAGS)
      // A meeting may open its own question. The rule file is in every seat's
      // system prompt, so the room can be told what to decide without the CLI
      // holding the question.
      const topic = single(options.topic)

      const configDir = single(options.config) ?? DEFAULT_CONFIG
      const brief = single(options.brief)
      const context = await collectContext(options)
      const onProgress = (line: string) => {
        process.stderr.write(`${line}\n`)
      }
      const shared = {
        configDir,
        topic,
        ...brief
          ? { brief }
          : {},
        ...context.length
          ? { context }
          : {},
        onProgress
      }

      const resumeDir = single(options.resume)
      const result = resumeDir
        ? await resumeRoundtable({ ...shared, runDir: resumeDir })
        : await runRoundtable({ ...shared, outDir: single(options.out) ?? defaultOutDir() })

      // Exactly one summary line: stdout when passed, stderr otherwise, so a
      // pipeline only sees a passing meeting as output.
      const line = summarize(result)
      if (result.status === 'passed') {
        process.stdout.write(`${line}\n`)
      }
      else {
        process.stderr.write(`${line}\n`)
      }
      process.exitCode = result.status === 'passed'
        ? EXIT_PASSED
        : EXIT_REJECTED
    }
    catch (error) {
      fail(error)
    }
  })

cli
  .command('check', 'Validate table.md and seats without paying for a call')
  .option('--config <dir>', 'Roundtable directory', { default: DEFAULT_CONFIG })
  .action(async (options: Record<string, string | string[] | undefined>) => {
    try {
      rejectUnknown('check', options, CHECK_FLAGS)
      const configDir = single(options.config) ?? DEFAULT_CONFIG
      const loaded = await loadRoundtable({ configDir })
      const { table, seats } = loaded
      const seatsText = `${seats.length} seat${seats.length === 1
        ? ''
        : 's'}`
      process.stdout.write(
        `roundtable: ok · ${seatsText} · duration ${formatElapsed(table.durationMs)} · maxPoolTokens ${table.maxPoolTokens} · threshold ${table.threshold}\n`
      )
      process.stdout.write(`  title: ${table.title}\n`)
      const listing = seats
        .map(seat => `${seat.id}(${seat.role})`)
        .join(', ')
      process.stdout.write(`  seats: ${listing}\n`)
    }
    catch (error) {
      fail(error)
    }
  })

cli
  .command('init [dir]', 'Write an example roundtable you can edit')
  .option('--force', 'Overwrite files that already exist')
  .action(async (dir: string | undefined, options: Record<string, boolean | undefined>) => {
    try {
      rejectUnknown('init', options, INIT_FLAGS)
      const target = single(dir) ?? DEFAULT_CONFIG
      const written = await writeExample(target, options.force === true)
      process.stdout.write(`roundtable: wrote ${written.length} files to ${resolve(target)}\n`)
      for (const path of written) {
        process.stdout.write(`  ${path}\n`)
      }
      process.stdout.write(`next: ci-kit-roundtable check --config ${target}\n`)
    }
    catch (error) {
      fail(error)
    }
  })

cli.help()
cli.version(pkg.version)
// cac throws on an unknown flag instead of reporting it; keep its message but
// route it through the same one-line, exit-2 contract as every other usage error.
try {
  cli.parse(process.argv, { run: false })
  if (!cli.matchedCommand && cli.args.length && !cli.options.help)
    throw new UsageError('Unknown command')
  await cli.runMatchedCommand()
}
catch (error) {
  fail(error)
}
