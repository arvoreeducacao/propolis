import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { startAgentDispatcher } from './agents/dispatcher.js'
import { bootstrapBoards } from './bootstrap.js'
import { loadConfig } from './config.js'
import { openDatabase, setDatabase } from './db/database.js'
import { startRules } from './rules/scheduler.js'
import { createApp } from './server/app.js'
import { startSlack } from './slack/index.js'

const config = loadConfig()
setDatabase(openDatabase(join(config.dataDir, 'propolis.sqlite')))
if (config.bootstrapFile) bootstrapBoards(config.bootstrapFile)

const app = createApp(config)
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`propolis listening on ${info.port}`)
})
startAgentDispatcher(config)
startRules(config)
await startSlack(config)
