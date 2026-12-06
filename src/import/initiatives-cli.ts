import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadConfig } from '../config.js'
import { databaseLocation, openDatabase, postgresOptions, setDatabase } from '../db/database.js'
import { importInitiatives, parseInitiativesFile } from './initiatives.js'

const argv = process.argv.slice(2).filter((argument, index) => !(index === 0 && argument === '--'))
const { values } = parseArgs({ args: argv, options: { file: { type: 'string' } } })
if (!values.file) {
  console.error('usage: pnpm run import:initiatives -- --file initiatives.json')
  process.exit(2)
}

const config = loadConfig()
setDatabase(openDatabase(databaseLocation(config), postgresOptions(config)))
const report = importInitiatives(parseInitiativesFile(JSON.parse(readFileSync(values.file, 'utf8'))))

console.log(
  `initiatives imported ${report.initiatives.imported}, skipped ${report.initiatives.skipped}; streams ${report.streams}; tasks ${report.tasks}; events ${report.events}; request links ${report.requestLinks}; milestones imported ${report.milestones.imported}, skipped ${report.milestones.skipped}; people matched ${report.people.matched}, created ${report.people.created}`,
)
for (const mismatch of report.mismatches) console.error(`mismatch ${mismatch}`)
if (report.verified) {
  console.log('verified: every initiative, task and milestone in the file is stored and counts match')
} else {
  console.error('verification failed')
  process.exit(1)
}
