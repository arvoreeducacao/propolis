import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from 'node:worker_threads'
import type { Database, Row, SqlValue, Statement } from './database.js'
import { migrate } from './migrate.js'

export interface PostgresOptions {
  searchPath?: string
  iamRegion?: string
  statementTimeoutMs?: number
}

type Message =
  | { kind: 'query'; sql: string; params: SqlValue[] }
  | { kind: 'exec'; sql: string }
  | { kind: 'begin' | 'commit' | 'rollback' | 'close' }

interface Reply {
  id: number
  rows?: Row[]
  changes?: number
  error?: { message: string; code?: string; detail?: string; constraint?: string }
}

interface Link {
  worker: Worker
  port: MessagePort
  flag: Int32Array
}

const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/

export function toPostgresPlaceholders(sql: string): string {
  let result = ''
  let index = 0
  let quote: string | undefined
  for (const char of sql) {
    if (quote) {
      if (char === quote) quote = undefined
      result += char
    } else if (char === "'" || char === '"') {
      quote = char
      result += char
    } else if (char === '?') {
      index += 1
      result += `$${index}`
    } else {
      result += char
    }
  }
  return result
}

export function waitForSignal(flag: Int32Array, timeoutMs: number): boolean {
  const deadline = performance.now() + timeoutMs
  while (Atomics.load(flag, 0) === 0) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) return false
    Atomics.wait(flag, 0, 0, remaining)
  }
  return true
}

export function openPostgresDatabase(url: string, options: PostgresOptions = {}): Database {
  const db = connectPostgres(url, options)
  try {
    migrate(db)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

export function connectPostgres(url: string, options: PostgresOptions = {}): Database {
  if (options.searchPath && !SAFE_IDENTIFIER.test(options.searchPath))
    throw new Error(`invalid schema name: ${options.searchPath}`)
  const statementTimeoutMs = options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS
  const callTimeoutMs = statementTimeoutMs * 2 + 10_000
  const translated = new Map<string, string>()
  let link: Link | undefined
  let nextId = 0
  let inTransaction = false
  let transactionLost = false
  let closed = false

  function start(): Link {
    const flag = new Int32Array(new SharedArrayBuffer(4))
    const { port1, port2 } = new MessageChannel()
    const worker = new Worker(new URL('./postgres-worker.js', import.meta.url), {
      workerData: {
        url,
        searchPath: options.searchPath,
        iamRegion: options.iamRegion,
        statementTimeoutMs,
        signal: flag.buffer,
        port: port2,
      },
      transferList: [port2],
    })
    worker.unref()
    port1.unref()
    return { worker, port: port1, flag }
  }

  function drop(): void {
    if (!link) return
    void link.worker.terminate()
    link.port.close()
    link = undefined
    if (inTransaction) transactionLost = true
  }

  function call(message: Message): Reply {
    if (closed) throw new Error('database is closed')
    if (transactionLost) throw new Error('the connection to postgres was lost inside a transaction')
    link ??= start()
    nextId += 1
    const id = nextId
    Atomics.store(link.flag, 0, 0)
    link.port.postMessage({ ...message, id })
    if (!waitForSignal(link.flag, callTimeoutMs)) {
      drop()
      throw new Error(`postgres did not answer within ${callTimeoutMs} ms`)
    }
    const received = receiveMessageOnPort(link.port)
    const reply = received?.message as Reply | undefined
    if (!reply || reply.id !== id) {
      drop()
      throw new Error('postgres worker answered out of order')
    }
    if (reply.error) {
      throw Object.assign(new Error(reply.error.message), {
        code: reply.error.code,
        detail: reply.error.detail,
        constraint: reply.error.constraint,
      })
    }
    return reply
  }

  function rollbackQuietly(): void {
    try {
      call({ kind: 'rollback' })
    } catch (error) {
      console.error('postgres rollback failed', error)
    }
  }

  function placeholders(sql: string): string {
    let text = translated.get(sql)
    if (text === undefined) {
      text = toPostgresPlaceholders(sql)
      translated.set(sql, text)
    }
    return text
  }

  function query(sql: string, params: SqlValue[]): Reply {
    return call({ kind: 'query', sql: placeholders(sql), params })
  }

  return {
    dialect: 'postgres',
    prepare(sql: string): Statement {
      return {
        get: (...params: SqlValue[]) => query(sql, params).rows?.[0],
        all: (...params: SqlValue[]) => query(sql, params).rows ?? [],
        run: (...params: SqlValue[]) => ({ changes: query(sql, params).changes ?? 0 }),
      }
    },
    exec(sql: string): void {
      call({ kind: 'exec', sql })
    },
    transaction<T>(operation: () => T): T {
      call({ kind: 'begin' })
      inTransaction = true
      try {
        const result = operation()
        call({ kind: 'commit' })
        return result
      } catch (error) {
        if (!transactionLost) rollbackQuietly()
        throw error
      } finally {
        inTransaction = false
        transactionLost = false
      }
    },
    close(): void {
      if (closed) return
      try {
        if (link) call({ kind: 'close' })
      } finally {
        closed = true
        drop()
      }
    },
  }
}
