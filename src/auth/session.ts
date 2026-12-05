import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { personForSession } from '../domain/people.js'
import type { Person } from '../domain/types.js'

export const SESSION_COOKIE = 'propolis_session'

export type AuthEnv = { Variables: { person: Person } }

export function currentPerson(c: Context): Person | undefined {
  const sessionId = getCookie(c, SESSION_COOKIE)
  return sessionId ? personForSession(sessionId) : undefined
}

export const requirePerson: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const person = currentPerson(c)
  if (!person) return c.json({ error: 'unauthenticated' }, 401)
  c.set('person', person)
  await next()
}
