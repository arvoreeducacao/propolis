import { join } from 'node:path'
import { openPostgresDatabase, type PostgresOptions } from './postgres.js'
import type { Dialect } from './schema.js'
import { openSqliteDatabase } from './sqlite.js'

export type SqlValue = string | number | bigint | null | Uint8Array
export type Row = Record<string, SqlValue>

export interface Statement {
  get(...params: SqlValue[]): Row | undefined
  all(...params: SqlValue[]): Row[]
  run(...params: SqlValue[]): { changes: number }
}

export interface Database {
  readonly dialect: Dialect
  prepare(sql: string): Statement
  exec(sql: string): void
  transaction<T>(operation: () => T): T
  close(): void
}

const POSTGRES_URL = /^postgres(ql)?:\/\//

let current: Database | undefined

export function databaseLocation(config: { databaseUrl?: string; dataDir: string }): string {
  if (config.databaseUrl === undefined) return join(config.dataDir, 'propolis.sqlite')
  if (!POSTGRES_URL.test(config.databaseUrl))
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://')
  return config.databaseUrl
}

export function postgresOptions(config: {
  databaseIamAuth?: boolean
  databaseIamRegion?: string
}): PostgresOptions {
  if (!config.databaseIamAuth) return {}
  if (!config.databaseIamRegion)
    throw new Error('DATABASE_IAM_AUTH needs DATABASE_IAM_REGION or AWS_REGION to sign the token')
  return { iamRegion: config.databaseIamRegion }
}

export function openDatabase(location: string, options: PostgresOptions = {}): Database {
  return POSTGRES_URL.test(location) ? openPostgresDatabase(location, options) : openSqliteDatabase(location)
}

export function transaction<T>(db: Database, operation: () => T): T {
  return db.transaction(operation)
}

export function setDatabase(db: Database): void {
  current = db
}

export function database(): Database {
  if (!current) throw new Error('database not initialized')
  return current
}
