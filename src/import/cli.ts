import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadConfig } from '../config.js'
import { databaseLocation, openDatabase, postgresOptions, setDatabase } from '../db/database.js'
import { getBoard } from '../domain/boards.js'
import { importLegacyExport, parseLegacyExport } from './legacy-export.js'

function usage(): never {
  console.error('usage: pnpm run import -- --file export.json --board <board id> [--prefix REQ-]')
  process.exit(2)
}

const argv = process.argv.slice(2).filter((argument, index) => !(index === 0 && argument === '--'))
const { values } = parseArgs({
  args: argv,
  options: {
    file: { type: 'string' },
    board: { type: 'string' },
    prefix: { type: 'string' },
  },
})
if (!values.file || !values.board) usage()

const config = loadConfig()
setDatabase(openDatabase(databaseLocation(config), postgresOptions(config)))
const board = getBoard(values.board)
if (!board) {
  console.error(`board not found: ${values.board}. Create it first, for example with BOOTSTRAP_FILE.`)
  process.exit(2)
}

const data = parseLegacyExport(JSON.parse(readFileSync(values.file, 'utf8')))
const report = importLegacyExport(data, { boardId: board.id, prefix: values.prefix ?? board.prefix })

console.log(
  `total ${report.total}, open ${report.open}, closed ${report.closed}, imported ${report.imported}, skipped ${report.skipped}, failed ${report.failed.length}`,
)
for (const failure of report.failed) console.error(`failed ${failure.id}: ${failure.error}`)
for (const mismatch of report.mismatches) console.error(`mismatch ${mismatch}`)
if (report.verified) {
  console.log('verified: every request in the file is on the board and counts match')
} else {
  console.error('verification failed')
  process.exit(1)
}
