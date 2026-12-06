import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadConfig } from '../config.js'
import { copyDatabase } from './copy.js'
import { databaseLocation, postgresOptions } from './database.js'
import { openPostgresDatabase } from './postgres.js'
import { openSqliteDatabase, snapshotSqlite } from './sqlite.js'

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

const argv = process.argv.slice(2).filter((argument, index) => !(index === 0 && argument === '--'))
const { values } = parseArgs({ args: argv, options: { from: { type: 'string' } } })
const config = loadConfig()
const from = values.from ?? join(config.dataDir, 'propolis.sqlite')
if (!config.databaseUrl)
  fail('usage: DATABASE_URL=postgres://... pnpm run db:copy-to-postgres -- [--from path/to/propolis.sqlite]')
const to = databaseLocation(config)
if (!existsSync(from)) fail(`SQLite file not found: ${from}`)

const folder = mkdtempSync(join(tmpdir(), 'propolis-copy-'))
const snapshotPath = join(folder, 'snapshot.sqlite')
try {
  snapshotSqlite(from, snapshotPath)
  const source = openSqliteDatabase(snapshotPath)
  const target = openPostgresDatabase(to, postgresOptions(config))
  try {
    console.log(`copying a snapshot of ${from}; writes made to it after this point are not copied`)
    const counts = copyDatabase(source, target)
    const width = Math.max(...counts.map((count) => count.table.length))
    for (const count of counts) {
      const mark = count.source === count.target ? 'ok' : 'MISMATCH'
      console.log(`${count.table.padEnd(width)}  source ${count.source}  target ${count.target}  ${mark}`)
    }
    const mismatched = counts.filter((count) => count.source !== count.target)
    if (mismatched.length > 0) {
      console.error(`counts differ in ${mismatched.map((count) => count.table).join(', ')}`)
      process.exitCode = 1
    } else {
      console.log('copy verified: every table has the same row count in both databases')
    }
  } finally {
    source.close()
    target.close()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  rmSync(folder, { recursive: true, force: true })
}
