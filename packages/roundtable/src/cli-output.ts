import type { RoundtableResult } from './index'

/** `42s` / `1m14s` / `1h02m`; whole minutes keep two-digit seconds so the shape stays one. */
export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.round(elapsedMs / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60)
    return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
  }
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return `${hours}h${String(minutes).padStart(2, '0')}m`
}

export function summarize(result: RoundtableResult): string {
  const { startedAt, finishedAt } = result.record
  // A terminal record always carries both ends; the guard only covers a
  // hand-edited record, where a missing end means "unknown elapsed".
  const elapsed = finishedAt
    ? new Date(finishedAt).getTime() - new Date(startedAt).getTime()
    : 0
  const { requests, statements } = result.summary.metrics
  return `roundtable: ${result.status} · ${statements} statements · ${requests ?? 'unknown'} requests · ${formatElapsed(elapsed)} · ${result.runDir}`
}
