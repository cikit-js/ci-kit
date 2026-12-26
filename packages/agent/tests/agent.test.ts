import type { AgentReport, AgentTask } from '../src'
import process from 'node:process'
import { expect, it, vi } from 'vitest'
import { definePipeline, defineStage, memoryStore } from '../../pipeline/src'
import { createAgent } from '../src'
import { codex } from '../src/codex'
import { journal } from '../src/events'
import { runProcess } from '../src/process'

const task: AgentTask = {
  cwd: process.cwd(),
  sandbox: 'read-only',
  instruction: 'inspect'
}
function report(): AgentReport {
  return {
    engine: 'fake',
    model: 'm',
    version: '1',
    toolCalls: 0,
    failedTools: 0,
    durationMs: 1,
    exitCode: 0,
    completed: true,
    usage: {
      input: 6,
      output: 1,
      requests: 1,
      unknown: false
    }
  }
}
const env = { AI_TEXT_PROVIDER: 'minimax-cn', AI_API_KEY: 'fake' }

it('handles malformed JavaScript inputs and waits for the acceptance result', async () => {
  const run = vi.fn(async () => ({
    message: 'done',
    report: report()
  }))
  const agent = createAgent({
    adapter: { run }
  })
  await expect(agent.run({ ...task, cwd: null as unknown as string })).rejects.toMatchObject({ kind: 'config' })
  expect(run).not.toHaveBeenCalled()
  const accept = (async () => false) as unknown as AgentTask['accept']
  await expect(agent.run({ ...task, accept })).rejects.toMatchObject({ kind: 'output' })
  expect(run).toHaveBeenCalledTimes(1)
})

it('preflights provider capabilities before spawning', async () => {
  const adapter = codex({ executable: 'nonexistent-ci-kit-test-engine', env })
  await expect(adapter.run(task, { type: 'object' })).rejects.toMatchObject({ kind: 'config' })
  await expect(codex({
    env: { ...env, AI_TEXT_PROVIDER: 'other' }
  }).run(task)).rejects.toMatchObject({ kind: 'config' })
  await expect(codex({
    env: { ...env, AI_TEXT_PROVIDER: 'other', AI_AGENT_PROVIDER: 'minimax-cn' }
  }).run(task)).rejects.toMatchObject({ kind: 'config' })
  await expect(adapter.run(task)).rejects.toMatchObject({
    kind: 'engine',
    report: {
      usage: { requests: 0 }
    }
  })
  await expect(createAgent({ adapter }).run({
    ...task,
    signal: AbortSignal.abort()
  })).rejects.toMatchObject({ kind: 'cancelled' })
})

it('keeps known token totals after a corrupt event and emits no tool content', () => {
  const data = report()
  data.usage = { unknown: true }
  const events: unknown[] = []
  const session = journal(data, {
    ...task,
    onEvent: e => events.push(e)
  })
  session.line('{"type":"turn.started"}')
  const tool = '{"type":"item.completed","item":{"id":"a","type":"command_execution","exit_code":1,"command":"secret"}}'
  session.line(tool)
  session.line(tool)
  session.line('{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":60,"output_tokens":8}}')
  session.line('bad JSON')
  expect(session.finish()).toBe('protocol')
  expect(data).toMatchObject({
    toolCalls: 1,
    failedTools: 1,
    usage: {
      input: 100,
      cachedInput: 60,
      output: 8,
      unknown: true
    }
  })
  expect(JSON.stringify(events)).not.toContain('secret')
})

it('requires a completed task in addition to a successful process exit', async () => {
  const agent = createAgent({
    adapter: {
      run: async () => ({
        message: 'partial',
        report: {
          ...report(),
          completed: false
        }
      })
    }
  })
  await expect(agent.run(task)).rejects.toMatchObject({ kind: 'unknown' })
})

it('charges invalid output once and blocks incomplete research on pipeline recovery', async () => {
  const run = vi.fn(async () => ({
    message: '- Markdown',
    report: report()
  }))
  const agent = createAgent({
    adapter: { run }
  })
  const research = defineStage({
    name: 'research',
    effect: 'paid',
    input: { commit: 'snapshot' },
    run: async ctx => (await agent.run({
      ...task,
      onUsage: ctx.usage,
      output: {
        schema: { type: 'object' },
        parse: String
      }
    })).value
  })
  const pipeline = definePipeline({
    name: 'docs',
    stages: [research]
  })
  const opts = {
    runId: 'r',
    store: memoryStore()
  }
  await expect(pipeline.run(opts)).rejects.toMatchObject({
    report: {
      usage: { requests: 1, input: 6, output: 1 }
    }
  })
  await expect(pipeline.run(opts)).rejects.toMatchObject({ code: 'paid-unknown' })
  expect(run).toHaveBeenCalledTimes(1)
})

it('only reuses a validated research result', async () => {
  const run = vi.fn(async () => ({
    message: '{"port":80}',
    report: report()
  }))
  const agent = createAgent({
    adapter: { run }
  })
  const research = defineStage({
    name: 'research',
    effect: 'paid',
    input: { commit: 'snapshot' },
    run: async ctx => (await agent.run({
      ...task,
      onUsage: ctx.usage,
      output: {
        schema: { type: 'object' },
        parse: v => Number((v as { port: number }).port)
      }
    })).value
  })
  const pipeline = definePipeline({
    name: 'docs',
    stages: [research]
  })
  const opts = {
    runId: 'r',
    store: memoryStore()
  }
  expect((await pipeline.run(opts)).get(research)).toBe(80)
  expect((await pipeline.run(opts)).get(research)).toBe(80)
  expect(run).toHaveBeenCalledTimes(1)
  await expect(agent.run({
    ...task,
    accept: () => false
  })).rejects.toMatchObject({ kind: 'output' })
})

it('stops an unresponsive child', async () => {
  const controller = new AbortController()
  const exit = runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    cwd: task.cwd,
    env: {},
    signal: controller.signal,
    line: () => {}
  })
  controller.abort()
  expect(await exit).not.toBe(0)
})
