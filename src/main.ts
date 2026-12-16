import { serve } from '@hono/node-server'
import { startAgentDispatcher } from './agents/dispatcher.js'
import { configureAgentProgress, stopRequestResponse, watchAgentResponse } from './agents/progress.js'
import { bootstrapBoards } from './bootstrap.js'
import { loadConfig } from './config.js'
import { databaseLocation, openDatabase, postgresOptions, setDatabase } from './db/database.js'
import { getPerson } from './domain/people.js'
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
startAgentDispatcher(config, {
  onAccepted: watchAgentResponse,
  onQuiet: (request, personId) => {
    void stopRequestResponse(request.id, getPerson(personId)?.name).catch((error) =>
      console.error('could not stop the agent', error),
    )
  },
})
startRules(config)
await startSlack(config)
