import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createSession, upsertEmailPerson, upsertNamedPerson, upsertSlackPerson } from '../domain/people.js'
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
