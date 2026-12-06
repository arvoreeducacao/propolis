import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { issueApiToken, verifyApiToken } from '../domain/api-tokens.js'
import { createBoard } from '../domain/boards.js'
import {
  createInitiative,
  createMilestone,
  addStream,
  createTask,
  insertTaskEvent,
  linkRequest,
  listTaskEvents,
} from '../domain/initiatives.js'
import { createSession, personForSession, upsertSlackPerson } from '../domain/people.js'
import { addMessage, createRequest, getRequest, listActivities } from '../domain/requests.js'
import { addMark, latestMarkRule } from '../rules/marks.js'
import { COPY_ORDER, copyDatabase, listTables } from './copy.js'
import { type Database, setDatabase } from './database.js'
import { openPostgresDatabase } from './postgres.js'
import { openSqliteDatabase } from './sqlite.js'
import { createTestSchema, dropTestSchema, testDatabaseUrl } from './test-database.js'

const url = testDatabaseUrl()

function columns(db: Database, table: string): string[] {
  const sql =
    db.dialect === 'sqlite'
      ? `SELECT name, CASE WHEN "notnull" = 1 OR pk > 0 THEN 1 ELSE 0 END AS required FROM pragma_table_info('${table}')`
      : `SELECT column_name AS name, CASE WHEN is_nullable = 'NO' THEN 1 ELSE 0 END AS required
         FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`
  return db
    .prepare(sql)
    .all()
    .map((row) => `${row.name}${Number(row.required) === 1 ? ' required' : ''}`)
    .sort()
}

describe.skipIf(!url)('copy from sqlite to postgres', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  })

  function sqlite(): Database {
    const folder = mkdtempSync(join(tmpdir(), 'propolis-copy-test-'))
    const db = openSqliteDatabase(join(folder, 'source.sqlite'))
    cleanups.push(() => {
      db.close()
      rmSync(folder, { recursive: true, force: true })
    })
    return db
  }

  function postgres(): Database {
    const target = url as string
    const schema = createTestSchema(target)
    const db = openPostgresDatabase(target, { searchPath: schema })
    cleanups.push(() => {
      db.close()
      dropTestSchema(target, schema)
    })
    return db
  }

  function seed(): { token: string; session: string; taskId: string; requestId: string } {
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
    const person = upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva', email: 'ana@example.com' })
    const session = createSession(person.id)
    const { token } = issueApiToken({ name: 'agent', boardId: 'tech' })
    const first = createRequest({
      boardId: 'tech',
      title: 'Export fails',
      requesterId: person.id,
      externalReference: { origin: 'desk', reference: '42' },
    })
    createRequest({ boardId: 'tech', title: 'Second', requesterId: person.id })
    addMessage({ requestId: first.id, text: 'Looking', voice: 'team', origin: 'board', slackTs: '1.1' })
    addMark('board:tech', 'rotation:a', new Date('2030-01-07T09:00:00.000Z'))
    addMark('board:tech', 'rotation:b', new Date('2030-01-07T09:00:00.000Z'))
    const initiative = createInitiative({ name: 'Plan', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const stream = addStream(initiative.id, { name: 'Reader' })
    const task = createTask({ initiativeId: initiative.id, title: 'Ship', streamId: stream.id })
    linkRequest(task.id, first.id)
    createMilestone({ initiativeId: initiative.id, title: 'Beta', dueOn: '2030-02-01' })
    return { token, session, taskId: task.id, requestId: first.id }
  }

  it('creates the same tables and columns in both databases', () => {
    const source = sqlite()
    const target = postgres()
    expect(listTables(target)).toEqual(listTables(source))
    expect([...COPY_ORDER].sort()).toEqual(listTables(source))
    for (const table of COPY_ORDER) expect(columns(target, table), table).toEqual(columns(source, table))
  })

  it('copies every row with its id and moves the id counters past them', () => {
    const source = sqlite()
    setDatabase(source)
    const seeded = seed()
    const activityIds = listActivities(seeded.requestId).map((activity) => activity.id)
    const eventIds = listTaskEvents(seeded.taskId).map((event) => event.id)

    const target = postgres()
    const counts = copyDatabase(source, target)
    expect(counts.map((count) => count.table)).toEqual([...COPY_ORDER])
    for (const count of counts) expect(count.target, count.table).toBe(count.source)
    expect(counts.find((count) => count.table === 'activities')?.target).toBeGreaterThan(0)

    setDatabase(target)
    expect(getRequest(seeded.requestId)?.title).toBe('Export fails')
    expect(listActivities(seeded.requestId).map((activity) => activity.id)).toEqual(activityIds)
    expect(listTaskEvents(seeded.taskId).map((event) => event.id)).toEqual(eventIds)
    expect(personForSession(seeded.session)?.name).toBe('Ana Silva')
    expect(verifyApiToken(seeded.token)?.boardId).toBe('tech')
    expect(latestMarkRule('board:tech', 'rotation:')).toBe('rotation:b')

    const next = addMessage({ requestId: seeded.requestId, text: 'New', voice: 'team', origin: 'board' })
    expect(next?.id).toBe(Math.max(...activityIds) + 1)
    const event = insertTaskEvent({
      taskId: seeded.taskId,
      kind: 'checked',
      at: '2030-01-08T00:00:00.000Z',
      data: {},
    })
    expect(event.id).toBe(Math.max(...eventIds) + 1)
    addMark('board:tech', 'rotation:a', new Date('2030-01-07T09:00:00.000Z'))
    expect(latestMarkRule('board:tech', 'rotation:')).toBe('rotation:a')
    expect(createRequest({ boardId: 'tech', title: 'Third', requesterId: 'slack:U1' }).id).toBe('REQ-3')
  })

  it('refuses a target that already has rows and leaves it as it was', () => {
    const source = sqlite()
    setDatabase(source)
    seed()
    const target = postgres()
    setDatabase(target)
    createBoard({ id: 'other', name: 'Other', prefix: 'OT-' })
    expect(() => copyDatabase(source, target)).toThrow('target is not empty: boards')
    expect(target.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 0 })
  })

  it('writes nothing when a row fails to copy', () => {
    const source = sqlite()
    setDatabase(source)
    seed()
    source.exec('PRAGMA foreign_keys = OFF')
    source.prepare("UPDATE activities SET request_id = 'REQ-404' WHERE id = 1").run()
    const target = postgres()
    expect(() => copyDatabase(source, target)).toThrow()
    for (const table of COPY_ORDER) {
      expect(target.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 })
    }
  })
})
