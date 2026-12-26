import type { LoadedRoundtable } from './config'
import type { Statement } from './prompt'
import type { AttemptState, RecordVerdict } from './record'
import { finalVotes, outputFrom } from './engine'
import { judgeMeeting, readVerdict, vetoReason } from './verdict'

/** Turn the finished pool into the meeting's verdict. */
export function judgeAttempt(loaded: LoadedRoundtable, statements: Statement[]): RecordVerdict {
  const seats = loaded.seats.filter(seat => seat.enabled)
  const { mode, outputStrategy } = loaded.table
  if (mode === 'conversation') {
    const passed = statements.some(s => s.status === 'completed' && s.speech?.trim())
    return {
      passed,
      score: Number(passed),
      vetoed: []
    }
  }
  if (mode === 'proposal' && !loaded.table.outputFields && statements.some(s => s.status === 'completed' && s.submission))
    return { passed: true, score: 1, vetoed: [] }
  if (loaded.table.outputFields) {
    const output = outputFrom(statements, loaded.table.outputFields, outputStrategy)
    if (output && Object.keys(output).length === Object.keys(loaded.table.outputFields).length) {
      return { passed: true, vetoed: [], score: 1 }
    }
  }
  const votes = finalVotes(seats, statements)
  if (mode === 'proposal' || (mode === 'review' && !votes.length))
    return { passed: false, score: 0, vetoed: [] }
  if (!votes.length && !loaded.table.outputFields) {
    const passed = statements.some(statement => statement.status === 'completed' && statement.speech?.trim())
    return {
      passed,
      vetoed: [],
      score: passed ? 1 : 0
    }
  }
  const judgement = judgeMeeting(seats, votes, loaded.table)
  return {
    passed: judgement.passed,
    vetoed: judgement.vetoed,
    score: judgement.score
  }
}

/** The reason a statement states, from its JSON when it has one. */
function statedReason(statement: Statement): string {
  const parsed = readVerdict(statement.structured)
  const reason = vetoReason(parsed, parsed.verdict !== undefined
    ? ''
    : statement.content)
  if (reason) {
    return reason
  }
  // Nothing readable in a structured field: the raw text is still what the seat
  // said, and quoting it beats telling the next round "否决" with no detail.
  return parsed.verdict !== undefined
    ? statement.content.trim().slice(0, 200)
    : ''
}

/** Veto reasons from the last attempt, worded for the next one to read. */
export function rejectionNotes(loaded: LoadedRoundtable, attempt: AttemptState | undefined): string[] {
  if (!attempt?.verdict) {
    return []
  }
  const notes: string[] = []
  const seen = new Set<string>()
  for (const seatId of [...attempt.verdict.vetoed]) {
    if (seen.has(seatId)) {
      continue
    }
    seen.add(seatId)
    const seat = loaded.byId.get(seatId)
    const label = seat
      ? `${seat.identity.name}（${seat.role}）`
      : seatId
    const statement = [...attempt.statements].reverse().find(item => item.seat === seatId && item.status === 'completed')
    notes.push(`${label}：${statement
      ? statedReason(statement) || '否决'
      : '否决'}`)
  }
  for (const statement of attempt.statements) {
    if (statement.status !== 'invalid-veto') {
      continue
    }
    const seat = loaded.byId.get(statement.seat)
    const label = seat
      ? `${seat.identity.name}（${seat.role}）`
      : statement.seat
    notes.push(`${label}：${statedReason(statement) || '未写理由'}（否决未写理由，未计入）`)
  }
  return notes
}
