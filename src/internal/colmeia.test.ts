import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import { createInitiative, createTask } from '../domain/initiatives.js'
import { createSession, upsertEmailPerson, upsertNamedPerson, upsertSlackPerson } from '../domain/people.js'
import { changeStage, createRequest } from '../domain/requests.js'
import { colmeiaRoutes } from './colmeia.js'

const KEY = 'test-colmeia-key'

function call(headers: Record<string, string> = {}) {
  return colmeiaRoutes().request('/users', { headers })
}

describe('colmeia users route', () => {
  beforeEach(() => {
    openTestDatabase()
    process.env.COLMEIA_API_KEY = KEY
  })

  afterEach(() => {
    delete process.env.COLMEIA_API_KEY
  })

  it('answers 401 when the key is not configured', async () => {
    delete process.env.COLMEIA_API_KEY
    expect((await call({ 'x-api-key': KEY })).status).toBe(401)
    process.env.COLMEIA_API_KEY = ''
    expect((await call({ 'x-api-key': '' })).status).toBe(401)
    expect((await call()).status).toBe(401)
  })

  it('answers 401 when the key is missing or wrong', async () => {
    expect((await call()).status).toBe(401)
    expect((await call({ 'x-api-key': 'wrong' })).status).toBe(401)
    expect((await call({ 'x-api-key': `${KEY}x` })).status).toBe(401)
  })

  it('lists only people who signed in, with the agreed shape', async () => {
    const ana = upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva', email: 'ana@example.com' })
    const bruno = upsertEmailPerson({ email: 'Bruno@Example.com', name: 'Bruno Costa' })
    upsertSlackPerson({ slackUserId: 'U3', name: 'Requester Only' })
    upsertNamedPerson({ id: 'intake:form', name: 'Form' })
    createSession(ana.id)
    createSession(bruno.id)
    createSession(bruno.id)

    const response = await call({ 'x-api-key': KEY })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { users: Record<string, unknown>[] }
    expect(Object.keys(body)).toEqual(['users'])
    expect(body.users).toEqual([
      { id: bruno.id, email: 'bruno@example.com', name: 'Bruno Costa', active: true },
      { id: ana.id, email: 'ana@example.com', name: 'Ana Silva', active: true },
    ])
  })

  it('returns null for a missing e-mail', async () => {
    const person = upsertSlackPerson({ slackUserId: 'U9', name: 'No Mail' })
    createSession(person.id)
    const body = (await (await call({ 'x-api-key': KEY })).json()) as { users: unknown[] }
    expect(body.users).toEqual([{ id: person.id, email: null, name: 'No Mail', active: true }])
  })

  it('does not echo the key in the response', async () => {
    const response = await call({ 'x-api-key': 'wrong-key-value' })
    expect(await response.text()).not.toContain('wrong-key-value')
  })
})

describe('colmeia work route', () => {
  const today = new Date().toISOString().slice(0, 10)
  const work = (query: string, key = KEY) =>
    colmeiaRoutes().request(`/work?${query}`, { headers: { 'x-api-key': key } })

  beforeEach(() => {
    openTestDatabase()
    process.env.COLMEIA_API_KEY = KEY
  })

  afterEach(() => {
    delete process.env.COLMEIA_API_KEY
  })

  it('answers 401 without the key and 400 for a bad period', async () => {
    expect((await work(`email=ana@example.com&from=${today}&to=${today}`, 'wrong')).status).toBe(401)
    expect((await work(`email=ana@example.com&from=${today}&to=2000-01-01`)).status).toBe(400)
    expect((await work('email=nobody&from=2030-01-01&to=2030-01-02')).status).toBe(400)
  })

  it('lists only the tasks and requests the person finished in the period', async () => {
    const ana = upsertEmailPerson({ email: 'ana@example.com', name: 'Ana Silva' })
    const bruno = upsertEmailPerson({ email: 'bruno@example.com', name: 'Bruno Costa' })
    const initiative = createInitiative({
      name: 'Reader Revamp',
      startsOn: '2030-01-07',
      endsOn: '2030-02-15',
    })
    createTask({ initiativeId: initiative.id, title: 'Ship the new shelf', ownerId: ana.id, status: 'done' })
    createTask({ initiativeId: initiative.id, title: 'Still going', ownerId: ana.id, status: 'doing' })
    createTask({ initiativeId: initiative.id, title: 'Not hers', ownerId: bruno.id, status: 'done' })
    createBoard({ id: 'tech', name: 'Pedidos Tech', prefix: 'PED-' })
    const closed = createRequest({
      boardId: 'tech',
      title: 'Fix the export',
      requesterId: bruno.id,
      ownerId: ana.id,
    })
    changeStage({ requestId: closed.id, stage: 'done', resolution: 'resolved' })
    createRequest({ boardId: 'tech', title: 'Open one', requesterId: bruno.id, ownerId: ana.id })

    const response = await work(`email=Ana@Example.com&from=${today}&to=${today}`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      tasks: { title: string; initiative: string }[]
      requests: { board: string; number: number; title: string }[]
    }
    expect(body.tasks.map((task) => [task.title, task.initiative])).toEqual([
      ['Ship the new shelf', 'Reader Revamp'],
    ])
    expect(body.requests.map((request) => [request.board, request.number, request.title])).toEqual([
      ['Pedidos Tech', closed.number, 'Fix the export'],
    ])

    const empty = (await (await work('email=ana@example.com&from=2000-01-01&to=2000-01-31')).json()) as {
      tasks: unknown[]
      requests: unknown[]
    }
    expect(empty).toEqual({ tasks: [], requests: [] })
  })
})
