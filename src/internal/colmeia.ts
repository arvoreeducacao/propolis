import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { database } from '../db/database.js'

interface AccountRow {
  id: string
  email: string | null
  name: string | null
}

export interface ColmeiaUser {
  id: string
  email: string | null
  name: string | null
  active: boolean
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

export function colmeiaKeyMatches(given: string | undefined): boolean {
  const expected = process.env.COLMEIA_API_KEY
  if (!expected || expected.length === 0 || !given) return false
  return timingSafeEqual(digest(given), digest(expected))
}

export function listColmeiaUsers(): ColmeiaUser[] {
  const rows = database()
    .prepare(
      `SELECT p.id AS id, p.email AS email, p.name AS name
       FROM people p
       WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.person_id = p.id)
          OR EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.person_id = p.id)
       ORDER BY p.id`,
    )
    .all() as unknown as AccountRow[]
  return rows.map((row) => ({
    id: row.id,
    email: row.email && row.email.length > 0 ? row.email : null,
    name: row.name && row.name.length > 0 ? row.name : null,
    active: true,
  }))
}

export function colmeiaRoutes(): Hono {
  const app = new Hono()
  app.get('/users', (c) => {
    if (!colmeiaKeyMatches(c.req.header('x-api-key'))) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    return c.json({ users: listColmeiaUsers() })
  })
  return app
}
