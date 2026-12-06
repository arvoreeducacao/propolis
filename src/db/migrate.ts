import type { Database } from './database.js'
import { migrations } from './schema.js'

const POSTGRES_MIGRATION_LOCK = 7_301_442

export function migrate(db: Database): number {
  const steps = migrations(db.dialect)
  return db.transaction(() => {
    if (db.dialect === 'postgres') db.prepare('SELECT pg_advisory_xact_lock(?)').run(POSTGRES_MIGRATION_LOCK)
    db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
    const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined
    if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run()
    const from = row?.version ?? 0
    let version = from
    while (version < steps.length) {
      db.exec(steps[version] as string)
      version += 1
    }
    if (version !== from) db.prepare('UPDATE schema_version SET version = ?').run(version)
    return version
  })
}
