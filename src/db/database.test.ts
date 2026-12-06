import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createBoard, getBoard } from '../domain/boards.js'
import { createInitiative, createTask, insertTaskEvent } from '../domain/initiatives.js'
import { findPersonBySlackId, upsertSlackPerson } from '../domain/people.js'
import { createRequest, getRequest, listActivities } from '../domain/requests.js'
import { addMark, latestMark, latestMarkRule } from '../rules/marks.js'
import { type Database, databaseLocation, transaction } from './database.js'
import { connectPostgres, toPostgresPlaceholders } from './postgres.js'
import { openTestDatabase, testDatabaseUrl } from './test-database.js'

describe('database', () => {
  let db: Database

  beforeEach(() => {
    db = openTestDatabase()
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
  })

  it('rolls back every write of a failed transaction', () => {
    expect(() =>
      transaction(db, () => {
        createBoard({ id: 'it', name: 'IT', prefix: 'IT-' })
        upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva' })
        throw new Error('stop')
      }),
    ).toThrow('stop')
    expect(getBoard('it')).toBeUndefined()
    expect(findPersonBySlackId('U1')).toBeUndefined()
    expect(createBoard({ id: 'it', name: 'IT', prefix: 'IT-' }).id).toBe('it')
  })

  it('refuses a transaction inside another one', () => {
    expect(() =>
      transaction(db, () => createRequest({ boardId: 'tech', title: 'Nested', requesterId: 'slack:U1' })),
    ).toThrow()
    expect(getRequest('REQ-1')).toBeUndefined()
  })

  it('keeps working after a statement fails outside a transaction', () => {
    expect(() => createBoard({ id: 'tech', name: 'Again', prefix: 'AGAIN-' })).toThrow()
    expect(createRequest({ boardId: 'tech', title: 'Still fine', requesterId: 'slack:U1' }).id).toBe('REQ-1')
  })

  it('returns counts and ids as numbers', () => {
    const request = createRequest({ boardId: 'tech', title: 'Numbers', requesterId: 'slack:U1' })
    const row = db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: unknown }
    expect(row.n).toBe(1)
    expect(typeof listActivities(request.id)[0]?.id).toBe('number')
    const initiative = createInitiative({ name: 'Plan', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const task = createTask({ initiativeId: initiative.id, title: 'First' })
    const first = insertTaskEvent({
      taskId: task.id,
      kind: 'checked',
      at: '2030-01-08T00:00:00.000Z',
      data: {},
    })
    const second = insertTaskEvent({
      taskId: task.id,
      kind: 'checked',
      at: '2030-01-08T00:00:00.000Z',
      data: {},
    })
    expect(second.id).toBe(first.id + 1)
  })

  it('reads the latest rule mark by insertion order, even within the same instant', () => {
    const at = new Date('2030-01-07T09:00:00.000Z')
    addMark('board:tech', 'rotation:a', at)
    addMark('board:tech', 'rotation:b', at)
    expect(latestMarkRule('board:tech', 'rotation:')).toBe('rotation:b')
    addMark('board:tech', 'rotation:a', at)
    expect(latestMarkRule('board:tech', 'rotation:')).toBe('rotation:a')
    addMark('board:tech', 'still_needed', new Date('2030-01-06T09:00:00.000Z'))
    expect(latestMark('board:tech', 'still_needed')).toBe('2030-01-06T09:00:00.000Z')
    expect(latestMarkRule('board:tech', 'nothing:')).toBeUndefined()
  })
})

describe.skipIf(!testDatabaseUrl())('postgres connection', () => {
  let db: Database

  beforeEach(() => {
    db = openTestDatabase()
  })

  function backendPid(): number {
    return Number((db.prepare('SELECT pg_backend_pid() AS pid').get() as { pid: number }).pid)
  }

  function terminate(pid: number): void {
    const admin = connectPostgres(testDatabaseUrl() as string)
    try {
      admin.prepare('SELECT pg_terminate_backend(?)').get(pid)
    } finally {
      admin.close()
    }
  }

  function retryOnce<T>(operation: () => T): T {
    try {
      return operation()
    } catch {
      return operation()
    }
  }

  it('opens a new connection after the old one is dropped', () => {
    const before = backendPid()
    terminate(before)
    expect(retryOnce(backendPid)).not.toBe(before)
    expect(createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' }).id).toBe('tech')
  })

  it('fails the transaction that lost its connection and recovers after it', () => {
    expect(() =>
      transaction(db, () => {
        createBoard({ id: 'lost', name: 'Lost', prefix: 'LOST-' })
        terminate(backendPid())
        createBoard({ id: 'lost-too', name: 'Lost too', prefix: 'LOST2-' })
      }),
    ).toThrow()
    expect(retryOnce(() => getBoard('lost'))).toBeUndefined()
    expect(getBoard('lost-too')).toBeUndefined()
    expect(createBoard({ id: 'after', name: 'After', prefix: 'AF-' }).id).toBe('after')
  })
})

describe('database location', () => {
  it('uses the SQLite file without DATABASE_URL and refuses an address that is not postgres', () => {
    expect(databaseLocation({ dataDir: 'data' })).toBe(join('data', 'propolis.sqlite'))
    expect(databaseLocation({ dataDir: 'data', databaseUrl: 'postgresql://db/propolis' })).toBe(
      'postgresql://db/propolis',
    )
    expect(() => databaseLocation({ dataDir: 'data', databaseUrl: 'mysql://db/propolis' })).toThrow(
      'DATABASE_URL must start with postgres://',
    )
  })
})

describe('postgres placeholders', () => {
  it('numbers question marks outside quoted text', () => {
    expect(
      toPostgresPlaceholders("SELECT * FROM t WHERE a = ? AND b = '?' AND \"c?\" = ? AND d = 'it''s ?'"),
    ).toBe("SELECT * FROM t WHERE a = $1 AND b = '?' AND \"c?\" = $2 AND d = 'it''s ?'")
  })
})
