import { RoundtableConfigError } from './config'

/** Usage errors are configuration errors: nothing could start. */
export class UsageError extends RoundtableConfigError {}

/**
 * A single-valued flag. cac hands back an array for a repeated flag, but
 * `--config`, `--topic`, `--brief`, `--out` and `--resume` mean one value, so the
 * last occurrence wins instead of being guessed at.
 */
export function single(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value)
    ? value.at(-1)
    : value
  const trimmed = raw?.trim()
  return trimmed || undefined
}

/**
 * `cac` camel-cases flag names (`--context-file` → `contextFile`). Reading a key
 * that was never populated is silent, so a renamed flag would change the meeting
 * without anyone noticing. Every accepted key is listed per subcommand; anything
 * else that still carries a value is a usage error.
 */
export function rejectUnknown(
  command: string,
  options: Record<string, unknown>,
  accepted: readonly string[]
): void {
  for (const key of Object.keys(options)) {
    if (key === '--' || accepted.includes(key)) {
      continue
    }
    throw new UsageError(`unknown option for ${command}: --${key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`)
  }
}

/** Flag keys exactly as `cac` reports them, one list per subcommand. */
export const RUN_FLAGS = [
  'config',
  'topic',
  'brief',
  'context',
  'contextFile',
  'out',
  'resume'
] as const
export const CHECK_FLAGS = ['config'] as const
export const INIT_FLAGS = ['force'] as const
