import type { Event, PlanEntry, Report, RunOptions, Store, Usage } from './types'
import { hash, identifier, PipelineError } from './values'

export function addUsage(target: Usage, usage: Usage) {
  for (const field of ['requests', 'input', 'output'] as const) {
    const count = usage[field]
    if (count === undefined)
      continue
    if (!Number.isSafeInteger(count) || count < 0)
      throw new PipelineError('invalid-usage')
    target[field] = (target[field] ?? 0) + count
  }
  if (usage.unknown)
    target.unknown = true
}

function reportKey(name: string, runId: string, attempt: number) {
  return `reports/${hash([name, runId])}/${attempt}`
}

export async function readReport(store: Store, name: string, runId: string, attempt: number): Promise<Report | undefined> {
  const raw = await store.read(reportKey(name, runId, attempt))
  return raw === undefined
    ? undefined
    : JSON.parse(raw)
}

export async function startReport(name: string, profile: string, plan: PlanEntry[], options: RunOptions) {
  const { store, now = Date.now } = options
  const runId = identifier(options.runId)
  const started = now()
  const report: Report = {
    name,
    runId,
    profile,
    attempt: 1,
    status: 'running',
    plan,
    events: [],
    usage: {},
    durationMs: 0
  }
  const key = () => reportKey(name, runId, report.attempt)
  while (!await store.create(key(), JSON.stringify(report)))
    report.attempt++

  async function save() {
    report.durationMs = now() - started
    await store.put(key(), JSON.stringify(report))
  }

  function begin(path: string, effect: Event['effect']) {
    const event: Event = {
      path,
      effect,
      attempts: 0,
      durationMs: 0,
      status: 'running',
      usage: {}
    }
    report.events.push(event)
    return event
  }

  return { report, save, begin, now }
}

export function formatReport(report: Report) {
  const lines = [`${report.name} / ${report.runId} #${report.attempt} (${report.profile}) ${report.status}`]
  for (const event of report.events) {
    const entry = report.plan.find(stage => stage.name === event.path.split('/')[0])
    const details = [
      event.path,
      event.status,
      entry?.decision === 'placeholder'
        ? 'placeholder'
        : entry?.preview ? 'preview' : undefined,
      event.effect,
      event.reason,
      event.operationId,
      event.recovery,
      `${event.durationMs}ms`
    ]
    lines.push(details.filter(Boolean).join(' '))
  }
  lines.push(`usage ${JSON.stringify(report.usage)}`)
  return lines.join('\n')
}
