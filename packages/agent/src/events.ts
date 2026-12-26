import type { AgentEvent, AgentReport, AgentTask } from './index'

function tokens(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
    ? n
    : undefined
}

/** Retain counts only. Raw commands, tool results, stderr and reasoning never enter reports. */
export function journal(report: AgentReport, task: AgentTask) {
  let failed = false
  let malformed = false
  let turns = 0
  let incomplete = false
  const usage = report.usage
  const seen = new Set<string>()
  const emit = (event: AgentEvent) => task.onEvent?.(event)
  return {
    line(line: string) {
      if (!line.trim())
        return
      try {
        const event = JSON.parse(line)
        if (typeof event?.type !== 'string')
          throw new TypeError('Missing event type')
        switch (event.type) {
          case 'turn.started':
            report.completed = false
            emit({ type: 'started' })
            break
          case 'turn.completed':{
            turns++
            report.completed = true
            const data = event.usage
            for (const [key, n] of [
              [
                'input',
                tokens(data?.input_tokens)
              ],
              [
                'output',
                tokens(data?.output_tokens)
              ],
              [
                'cachedInput',
                tokens(data?.cached_input_tokens)
              ],
              [
                'reasoningOutput',
                tokens(data?.reasoning_output_tokens)
              ]
            ] as const) {
              if (n !== undefined)
                usage[key] = (usage[key] ?? 0) + n
              else if (key === 'input' || key === 'output')
                incomplete = true
            }
            emit({ type: 'completed' })
            break
          }
          case 'error':
          case 'turn.failed':
            failed = true
            emit({ type: 'failed' })
            break
          case 'item.completed':{
            const item = event.item
            if (!item || typeof item.type !== 'string')
              throw new Error('Missing item type')
            if (![
              'command_execution',
              'mcp_tool_call',
              'web_search',
              'dynamic_tool_call'
            ].includes(item.type)) {
              break
            }
            if (item.id && seen.has(item.id))
              break
            if (item.id)
              seen.add(item.id)
            const bad = item.status === 'failed' || !!item.error || (typeof item.exit_code === 'number' && item.exit_code !== 0)
            report.toolCalls++
            if (bad)
              report.failedTools++
            emit({
              type: 'tool',
              tool: item.type === 'command_execution'
                ? 'command'
                : item.type === 'mcp_tool_call'
                  ? 'mcp'
                  : item.type === 'web_search'
                    ? 'search'
                    : 'other',
              failed: bad
            })
            break
          }
        }
      }
      catch {
        malformed = true
      }
    },
    finish() {
      usage.unknown = incomplete || !turns || !report.completed || malformed || failed || report.exitCode !== 0
      if (malformed)
        return 'protocol'
      if (failed)
        return 'failed'
      if (report.exitCode !== 0 || !report.completed)
        return 'unknown'
    }
  }
}
