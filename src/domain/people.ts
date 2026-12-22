import { randomUUID } from 'node:crypto'
import { database } from '../db/database.js'
import type { Person } from './types.js'

interface PersonRow {
  id: string
  slack_user_id: string | null
  name: string
  email: string | null
  avatar_url: string | null
  slack_user_token: string | null
  created_at: string
}

function toPerson(row: PersonRow): Person {
  return {
    id: row.id,
    slackUserId: row.slack_user_id ?? undefined,
    name: row.name,
    email: row.email ?? undefined,
    avatarUrl: row.avatar_url ?? undefined,
    slackUserToken: row.slack_user_token ?? undefined,
    createdAt: row.created_at,
  }
}

export function getPerson(id: string): Person | undefined {
  const row = database().prepare('SELECT * FROM people WHERE id = ?').get(id) as PersonRow | undefined
  return row ? toPerson(row) : undefined
}

export function findPersonBySlackId(slackUserId: string): Person | undefined {
  const row = database().prepare('SELECT * FROM people WHERE slack_user_id = ?').get(slackUserId) as
    | PersonRow
    | undefined
  return row ? toPerson(row) : undefined
}

export function findPersonByEmail(email: string): Person | undefined {
  const row = database()
    .prepare('SELECT * FROM people WHERE lower(email) = ? ORDER BY slack_user_id IS NULL, created_at LIMIT 1')
    .get(email.toLowerCase()) as PersonRow | undefined
  return row ? toPerson(row) : undefined
}

export function listPeople(): Person[] {
  const rows = database().prepare('SELECT * FROM people ORDER BY name').all() as unknown as PersonRow[]
  return rows.map(toPerson)
}

export function upsertSlackPerson(input: {
  slackUserId: string
  name: string
  email?: string
  avatarUrl?: string
  slackUserToken?: string
}): Person {
  const existing = findPersonBySlackId(input.slackUserId)
  if (existing) {
    database()
      .prepare(
        'UPDATE people SET name = ?, email = COALESCE(?, email), avatar_url = COALESCE(?, avatar_url), slack_user_token = COALESCE(?, slack_user_token) WHERE id = ?',
      )
      .run(
        input.name,
        input.email ?? null,
        input.avatarUrl ?? null,
        input.slackUserToken ?? null,
        existing.id,
      )
    return getPerson(existing.id) as Person
  }
  const id = `slack:${input.slackUserId}`
  database()
    .prepare(
      'INSERT INTO people (id, slack_user_id, name, email, avatar_url, slack_user_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      input.slackUserId,
      input.name,
      input.email ?? null,
      input.avatarUrl ?? null,
      input.slackUserToken ?? null,
      new Date().toISOString(),
    )
  return getPerson(id) as Person
}

export function upsertEmailPerson(input: { email: string; name: string; avatarUrl?: string }): Person {
  const email = input.email.toLowerCase()
  const id = `email:${email}`
  const existing = getPerson(id)
  if (existing) {
    database()
      .prepare('UPDATE people SET name = ?, avatar_url = COALESCE(?, avatar_url) WHERE id = ?')
      .run(input.name, input.avatarUrl ?? null, id)
    return getPerson(id) as Person
  }
  database()
    .prepare(
      'INSERT INTO people (id, slack_user_id, name, email, avatar_url, slack_user_token, created_at) VALUES (?, NULL, ?, ?, ?, NULL, ?)',
    )
    .run(id, input.name, email, input.avatarUrl ?? null, new Date().toISOString())
  return getPerson(id) as Person
}

export function setPersonAvatar(id: string, avatarUrl: string): void {
  database().prepare('UPDATE people SET avatar_url = ? WHERE id = ?').run(avatarUrl, id)
}

const SLACK_USER_ID = /^[UW][A-Z0-9]{6,}$/

export function slackUserIdOf(personId: string): string | undefined {
  const candidate = personId.startsWith('slack:') ? personId.slice('slack:'.length) : undefined
  return candidate && SLACK_USER_ID.test(candidate) ? candidate : undefined
}

export function needsProfile(person: Person | undefined): boolean {
  if (!person) return true
  const name = person.name.trim()
  return name.length === 0 || name === person.slackUserId || name === person.id || SLACK_USER_ID.test(name)
}

export function upsertNamedPerson(input: { id: string; name: string }): Person {
  const existing = getPerson(input.id)
  if (existing) {
    if (existing.name !== input.name) {
      database().prepare('UPDATE people SET name = ? WHERE id = ?').run(input.name, input.id)
    }
    return getPerson(input.id) as Person
  }
  database()
    .prepare(
      'INSERT INTO people (id, slack_user_id, name, email, avatar_url, slack_user_token, created_at) VALUES (?, NULL, ?, NULL, NULL, NULL, ?)',
    )
    .run(input.id, input.name, new Date().toISOString())
  return getPerson(input.id) as Person
}

export function personIdForSlackUser(slackUserId: string): string {
  return findPersonBySlackId(slackUserId)?.id ?? `slack:${slackUserId}`
}

export function createSession(personId: string, days = 30): string {
  const id = randomUUID()
  const now = new Date()
  const expires = new Date(now.getTime() + days * 86_400_000)
  database()
    .prepare('INSERT INTO sessions (id, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(id, personId, now.toISOString(), expires.toISOString())
  return id
}

export function personForSession(sessionId: string): Person | undefined {
  const row = database()
    .prepare('SELECT person_id FROM sessions WHERE id = ? AND expires_at > ?')
    .get(sessionId, new Date().toISOString()) as { person_id: string } | undefined
  return row ? getPerson(row.person_id) : undefined
}

export function deleteSession(sessionId: string): void {
  database().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
}
