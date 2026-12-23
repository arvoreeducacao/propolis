import { database } from '../db/database.js'

export function addMark(requestId: string, rule: string, at: Date): void {
  const stamp = at.toISOString()
  database()
    .prepare('DELETE FROM rule_marks WHERE request_id = ? AND rule = ? AND at = ?')
    .run(requestId, rule, stamp)
  database()
    .prepare('INSERT INTO rule_marks (request_id, rule, at) VALUES (?, ?, ?)')
    .run(requestId, rule, stamp)
}

export function latestMark(requestId: string, rule: string): string | undefined {
  const row = database()
    .prepare('SELECT at FROM rule_marks WHERE request_id = ? AND rule = ? ORDER BY id DESC LIMIT 1')
    .get(requestId, rule) as { at: string } | undefined
  return row?.at
}

export function latestMarkRule(requestId: string, rulePrefix: string): string | undefined {
  const row = database()
    .prepare(
      'SELECT rule FROM rule_marks WHERE request_id = ? AND substr(rule, 1, ?) = ? ORDER BY id DESC LIMIT 1',
    )
    .get(requestId, rulePrefix.length, rulePrefix) as { rule: string } | undefined
  return row?.rule
}

export interface Mark {
  id: number
  rule: string
  at: string
}

export function listMarks(requestId: string): Mark[] {
  const rows = database()
    .prepare('SELECT id, rule, at FROM rule_marks WHERE request_id = ? ORDER BY id')
    .all(requestId) as unknown as Mark[]
  return rows.map((row) => ({ ...row, id: Number(row.id) }))
}

export function removeMark(id: number): void {
  database().prepare('DELETE FROM rule_marks WHERE id = ?').run(id)
}

const VALIDATION_MARK = 'awaiting_validation'

export function markAwaitingValidation(requestId: string, at: Date): void {
  addMark(requestId, VALIDATION_MARK, at)
}

export function awaitsValidation(request: { id: string; stageSince: string }): boolean {
  const markedAt = latestMark(request.id, VALIDATION_MARK)
  return Boolean(markedAt && markedAt >= request.stageSince)
}
