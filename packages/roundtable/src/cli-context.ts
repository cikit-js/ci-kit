import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { RoundtableConfigError } from './config'

function asList(value: string | string[] | undefined): string[] {
  if (value === undefined || value === null) {
    return []
  }
  return Array.isArray(value)
    ? value
    : [value]
}

/**
 * Material flags, named exactly as `cac` reports them: `--context` arrives as
 * `context`, `--context-file` as `contextFile`. Both collapse into one ordered
 * list, so the seats see numbered items instead of a single blob.
 */
export function collectContext(options: Record<string, string | string[] | undefined>): Promise<string[]> {
  return materials(options.context, options.contextFile)
}

async function materials(
  literals: string | string[] | undefined,
  files: string | string[] | undefined
): Promise<string[]> {
  const context: string[] = []

  for (const item of asList(literals)) {
    const text = item.trim()
    if (text) {
      context.push(text)
    }
  }

  for (const file of asList(files)) {
    const path = resolve(file)
    try {
      context.push(await readFile(path, 'utf8'))
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new RoundtableConfigError(`--context-file not found: ${path}`)
      }
      throw new RoundtableConfigError(`--context-file unreadable: ${path} (${(error as Error).message})`)
    }
  }

  return context
}
