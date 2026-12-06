import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Database, Row, SqlValue, Statement } from './database.js'
import { migrate } from './migrate.js'

export function openSqliteDatabase(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const sqlite = new DatabaseSync(path)
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  const db = wrap(sqlite)
  migrate(db)
  return db
}

export function snapshotSqlite(path: string, into: string): void {
  const source = new DatabaseSync(path, { readOnly: true })
  try {
    source.prepare('VACUUM INTO ?').run(into)
  } finally {
    source.close()
  }
}

function wrap(sqlite: DatabaseSync): Database {
  return {
    dialect: 'sqlite',
    prepare(sql: string): Statement {
      const statement = sqlite.prepare(sql)
      return {
        get: (...params: SqlValue[]) => statement.get(...params) as Row | undefined,
        all: (...params: SqlValue[]) => statement.all(...params) as Row[],
        run: (...params: SqlValue[]) => ({ changes: Number(statement.run(...params).changes) }),
      }
    },
    exec(sql: string): void {
      sqlite.exec(sql)
    },
    transaction<T>(operation: () => T): T {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const result = operation()
        sqlite.exec('COMMIT')
        return result
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    close(): void {
      sqlite.close()
    },
  }
}
