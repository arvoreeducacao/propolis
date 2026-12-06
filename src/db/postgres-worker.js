import { workerData } from 'node:worker_threads'
import pg from 'pg'
import { connectionSettings } from './postgres-connection.js'

pg.types.setTypeParser(pg.types.builtins.INT8, Number)
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number)

const { url, searchPath, statementTimeoutMs, iamRegion, signal, port } = workerData
const flag = new Int32Array(signal)

let client
let transactionClient

let settings

async function connectionConfig() {
  settings ??= await connectionSettings({ url, searchPath, statementTimeoutMs, iamRegion })
  return settings
}

async function connect() {
  if (client) return client
  const next = new pg.Client(await connectionConfig())
  const forget = () => {
    if (client === next) client = undefined
  }
  next.on('error', forget)
  next.on('end', forget)
  await next.connect()
  client = next
  return next
}

function discard(connection) {
  if (client === connection) client = undefined
  connection.end().catch(() => undefined)
}

async function run(connection, query) {
  try {
    return await connection.query(query)
  } catch (error) {
    if (!(error instanceof pg.DatabaseError)) discard(connection)
    throw error
  }
}

function openTransaction() {
  if (transactionClient && transactionClient === client) return transactionClient
  throw new Error('the connection to postgres was lost inside a transaction')
}

async function handle(message) {
  switch (message.kind) {
    case 'query': {
      const connection = transactionClient ? openTransaction() : await connect()
      const result = await run(connection, { text: message.sql, values: message.params })
      return { rows: result.rows, changes: result.rowCount ?? 0 }
    }
    case 'exec': {
      const connection = transactionClient ? openTransaction() : await connect()
      await run(connection, message.sql)
      return {}
    }
    case 'begin': {
      if (transactionClient) throw new Error('a transaction is already open')
      const connection = await connect()
      await run(connection, 'BEGIN')
      transactionClient = connection
      return {}
    }
    case 'commit': {
      const connection = openTransaction()
      transactionClient = undefined
      await run(connection, 'COMMIT')
      return {}
    }
    case 'rollback': {
      const connection = transactionClient
      transactionClient = undefined
      if (connection && connection === client) await run(connection, 'ROLLBACK')
      return {}
    }
    case 'close': {
      const connection = client
      client = undefined
      transactionClient = undefined
      if (connection) await connection.end()
      return {}
    }
    default:
      throw new Error(`unknown message: ${message.kind}`)
  }
}

function describe(error) {
  return {
    message: error instanceof Error ? error.message : String(error),
    code: error?.code,
    detail: error?.detail,
    constraint: error?.constraint,
  }
}

port.on('message', async (message) => {
  let reply
  try {
    reply = { id: message.id, ...(await handle(message)) }
  } catch (error) {
    reply = { id: message.id, error: describe(error) }
  }
  port.postMessage(reply)
  Atomics.store(flag, 0, 1)
  Atomics.notify(flag, 0)
})
