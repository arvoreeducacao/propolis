import type { Database, Row, SqlValue } from './database.js'

export const COPY_ORDER = [
  'boards',
  'people',
  'requests',
  'activities',
  'sessions',
  'api_tokens',
  'deliveries',
  'rule_marks',
  'external_references',
  'initiatives',
  'initiative_streams',
  'initiative_tasks',
  'initiative_task_requests',
  'initiative_task_events',
  'milestones',
  'knowledge_documents',
  'knowledge_revisions',
] as const

const IDENTITY_TABLES = ['activities', 'initiative_task_events', 'rule_marks', 'knowledge_revisions'] as const
const MAX_PARAMS_PER_INSERT = 30_000
const MAX_ROWS_PER_INSERT = 500

export interface TableCount {
  table: string
  source: number
  target: number
}

export function listTables(db: Database): string[] {
  const sql =
    db.dialect === 'sqlite'
      ? "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND name <> 'schema_version' ORDER BY name"
      : "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> 'schema_version' ORDER BY table_name"
  return db
    .prepare(sql)
    .all()
    .map((row) => String(row.name))
}

function countRows(db: Database, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
  return Number(row.n)
}

function checkTables(db: Database, side: string): void {
  const expected = [...COPY_ORDER].sort()
  const actual = listTables(db)
  const missing = expected.filter((table) => !actual.includes(table))
  const unknown = actual.filter((table) => !(expected as string[]).includes(table))
  if (missing.length > 0 || unknown.length > 0)
    throw new Error(
      `${side} tables do not match the copy list (missing: ${missing.join(', ') || 'none'}; unknown: ${unknown.join(', ') || 'none'})`,
    )
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function insertRows(target: Database, table: string, rows: Row[]): void {
  const first = rows[0]
  if (!first) return
  const columns = Object.keys(first)
  const perInsert = Math.max(
    1,
    Math.min(MAX_ROWS_PER_INSERT, Math.floor(MAX_PARAMS_PER_INSERT / columns.length)),
  )
  const head = `INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES `
  const tuple = `(${columns.map(() => '?').join(', ')})`
  for (let start = 0; start < rows.length; start += perInsert) {
    const batch = rows.slice(start, start + perInsert)
    const params: SqlValue[] = batch.flatMap((row) => columns.map((column) => row[column] ?? null))
    target.prepare(head + batch.map(() => tuple).join(', ')).run(...params)
  }
}

function resetIdentity(target: Database, table: string): void {
  target
    .prepare(
      `SELECT setval(pg_get_serial_sequence(?, 'id'), COALESCE((SELECT MAX(id) FROM ${quote(table)}), 0) + 1, false)`,
    )
    .get(table)
}

export function copyDatabase(source: Database, target: Database): TableCount[] {
  checkTables(source, 'source')
  checkTables(target, 'target')
  const occupied = COPY_ORDER.filter((table) => countRows(target, table) > 0)
  if (occupied.length > 0) throw new Error(`target is not empty: ${occupied.join(', ')}`)
  target.transaction(() => {
    for (const table of COPY_ORDER) insertRows(target, table, source.prepare(`SELECT * FROM ${table}`).all())
    if (target.dialect === 'postgres') for (const table of IDENTITY_TABLES) resetIdentity(target, table)
  })
  return COPY_ORDER.map((table) => ({
    table,
    source: countRows(source, table),
    target: countRows(target, table),
  }))
}
