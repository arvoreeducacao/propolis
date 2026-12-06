import { randomBytes } from 'node:crypto'
import { afterAll } from 'vitest'
import { listTables } from './copy.js'
import { type Database, openDatabase, setDatabase } from './database.js'
import { connectPostgres, openPostgresDatabase } from './postgres.js'

interface PostgresTestDatabase {
  db: Database
  schema: string
  truncate: string
}

let postgres: PostgresTestDatabase | undefined

export function testDatabaseUrl(): string | undefined {
  const url = process.env.TEST_DATABASE_URL
  return url && url.length > 0 ? url : undefined
}

export function createTestSchema(url: string): string {
  const schema = `test_${randomBytes(6).toString('hex')}`
  const admin = connectPostgres(url)
  try {
    admin.exec(`CREATE SCHEMA ${schema}`)
  } finally {
    admin.close()
  }
  return schema
}

export function dropTestSchema(url: string, schema: string): void {
  const admin = connectPostgres(url)
  try {
    admin.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  } finally {
    admin.close()
  }
}

function freshPostgres(url: string): Database {
  if (!postgres) {
    const schema = createTestSchema(url)
    const db = openPostgresDatabase(url, { searchPath: schema })
    postgres = {
      db,
      schema,
      truncate: `TRUNCATE TABLE ${listTables(db).join(', ')} RESTART IDENTITY CASCADE`,
    }
  }
  postgres.db.exec(postgres.truncate)
  return postgres.db
}

export function openTestDatabase(): Database {
  const url = testDatabaseUrl()
  const db = url ? freshPostgres(url) : openDatabase(':memory:')
  setDatabase(db)
  return db
}

afterAll(() => {
  const url = testDatabaseUrl()
  if (!postgres || !url) return
  const { db, schema } = postgres
  postgres = undefined
  db.close()
  dropTestSchema(url, schema)
})
