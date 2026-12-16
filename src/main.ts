import { serve } from '@hono/node-server'
import { startAgentDispatcher } from './agents/dispatcher.js'
import { configureAgentProgress, watchAgentResponse } from './agents/progress.js'
import { bootstrapBoards } from './bootstrap.js'
import { loadConfig } from './config.js'
import { databaseLocation, openDatabase, postgresOptions, setDatabase } from './db/database.js'
import { startRules } from './rules/scheduler.js'
import { createApp } from './server/app.js'
import { startSlack } from './slack/index.js'

const config = loadConfig()
const db = openDatabase(databaseLocation(config), postgresOptions(config))
setDatabase(db)
console.log(`propolis storage: ${db.dialect}`)
if (config.bootstrapFile) bootstrapBoards(config.bootstrapFile)

const app = createApp(config)
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`propolis listening on ${info.port}`)
})
configureAgentProgress(config)
startAgentDispatcher(config, { onAccepted: watchAgentResponse })
startRules(config)
await startSlack(config)
