import type { AgentAdapter, AgentReport } from './index'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { journal } from './events'
import { AgentError } from './index'
import { runProcess } from './process'
import { relay } from './relay'

export interface CodexOptions {
  executable?: string
  env?: NodeJS.ProcessEnv
  maxRequests?: number
  /** Explicitly trusted local read-only stdio service, launched by the CLI. */
  readOnlyMcp?: { command: string, args: string[] }
  /** Explicit credentials are mandatory for custom endpoints. */
  provider?: {
    protocol: 'responses'
    model: string
    baseUrl: string
    apiKey: string
    verifiedSchema?: boolean
  }
}

function select(options: CodexOptions) {
  const env = options.env ?? process.env
  if (env.AI_AGENT_ENGINE && env.AI_AGENT_ENGINE !== 'codex')
    throw new AgentError('config')
  if (options.provider) {
    const { protocol, model, apiKey, baseUrl } = options.provider
    const url = URL.parse(baseUrl)
    if (protocol !== 'responses' || !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !model.trim() || !apiKey.trim())
      throw new AgentError('config')
    return options.provider
  }
  const provider = env.AI_AGENT_PROVIDER || env.AI_TEXT_PROVIDER
  const model = env.AI_AGENT_MODEL || env.AI_TEXT_MODEL || 'MiniMax-M4'
  const apiKey = env.AI_AGENT_API_KEY || (env.AI_TEXT_PROVIDER === 'minimax-cn'
    ? env.AI_API_KEY
    : undefined)
  if (provider !== 'minimax-cn' || model !== 'MiniMax-M4' || !apiKey?.trim())
    throw new AgentError('config')
  return {
    baseUrl: 'https://api.minimax.cn/v1',
    model,
    apiKey,
    verifiedSchema: false
  }
}

function isolated(home: string) {
  const env: NodeJS.ProcessEnv = {
    CODEX_HOME: home,
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home
  }
  for (const key of [
    'PATH',
    'SystemRoot',
    'windir',
    'PATHEXT',
    'COMSPEC',
    'LANG',
    'LC_ALL'
  ]) {
    if (process.env[key])
      env[key] = process.env[key]
  }
  return env
}

function config(url: string, model: string, service: CodexOptions['readOnlyMcp']) {
  if (service && !isAbsolute(service.command))
    throw new AgentError('config')
  const tools = service
    ? `
[mcp_servers.snapshot]
command = ${JSON.stringify(service.command)}
args = ${JSON.stringify(service.args)}
required = true
`
    : ''
  return `model_provider = "research"
model = ${JSON.stringify(model)}
approval_policy = "never"
model_reasoning_effort = "low"
web_search = "disabled"
[shell_environment_policy]
inherit = "none"
[model_providers.research]
name = "research"
wire_api = "responses"
base_url = ${JSON.stringify(url)}
request_max_retries = 0
stream_max_retries = 0
${tools}`
}

export function codex(options: CodexOptions = {}): AgentAdapter {
  return {
    async run(task, schema) {
      const provider = select(options)
      const limit = options.maxRequests ?? 32
      if (task.sandbox !== 'read-only' || (schema && !provider.verifiedSchema) || !Number.isSafeInteger(limit) || limit < 1)
        throw new AgentError('config')
      const cwd = resolve(task.cwd)
      if (!(await stat(cwd).catch(() => null))?.isDirectory())
        throw new AgentError('config')
      const start = Date.now()
      const deadline = AbortSignal.timeout(task.timeoutMs ?? 180000)
      const cleanup = new AbortController()
      const signal = AbortSignal.any([
        deadline,
        cleanup.signal,
        ...(task.signal
          ? [task.signal]
          : [])
      ])
      const binary = options.executable ?? 'codex'
      const home = await mkdtemp(join(tmpdir(), 'ci-kit-codex-'))
      const env = isolated(home)
      const report: AgentReport = {
        engine: 'codex',
        version: '',
        model: provider.model,
        durationMs: 0,
        exitCode: null,
        completed: false,
        toolCalls: 0,
        failedTools: 0,
        usage: { requests: 0, unknown: true }
      }
      let server: Awaited<ReturnType<typeof relay>> | undefined
      try {
        const code = await runProcess(binary, ['--version'], {
          cwd: home,
          env,
          signal,
          line: (line) => {
            const version = /^codex-cli ([\w.-]+)$/.exec(line)?.[1]
            if (version)
              report.version = version
          }
        })
        if (code !== 0 || !report.version)
          throw new AgentError('engine')
        server = await relay(provider, report.usage, limit, signal)
        const result = join(home, 'message.txt')
        await writeFile(join(home, 'config.toml'), config(server.url, provider.model, options.readOnlyMcp), { mode: 0o600 })
        const args = [
          'exec',
          '--json',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--no-subagents',
          '--no-read-memories',
          '--web-search',
          'disabled',
          '--skip-git-repo-check',
          '--ignore-rules',
          '--output-last-message',
          result
        ]
        if (schema) {
          const path = join(home, 'schema.json')
          await writeFile(path, JSON.stringify(schema))
          args.push('--output-schema', path)
        }
        const events = journal(report, task)
        report.exitCode = await runProcess(binary, [...args, '-'], {
          cwd,
          env,
          signal,
          input: task.instruction,
          line: events.line
        })
        const failure = events.finish()
        if (server.exceeded())
          throw new AgentError('budget')
        if (failure)
          throw new AgentError(failure)
        if (!report.usage.requests)
          throw new AgentError('protocol')
        if (!await stat(result).catch(() => undefined))
          throw new AgentError('output')
        if ((await stat(result)).size > 8 * 1024 * 1024)
          throw new AgentError('output')
        const message = await readFile(result, 'utf8')
        if (signal.aborted)
          throw new AgentError('cancelled')
        return { message, report }
      }
      catch (error) {
        const kind = task.signal?.aborted
          ? 'cancelled'
          : deadline.aborted
            ? 'timeout'
            : error instanceof AgentError
              ? error.kind
              : 'unknown'
        if (kind !== 'output')
          report.usage.unknown = true
        throw new AgentError(kind, report)
      }
      finally {
        report.durationMs = Date.now() - start
        cleanup.abort()
        server?.close()
        await rm(home, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  }
}
