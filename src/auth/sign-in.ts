import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'
import { createSession } from '../domain/people.js'
import { SESSION_COOKIE } from './session.js'

export const SESSION_DAYS = 30

export function startSession(c: Context, personId: string, secure: boolean): void {
  const sessionId = createSession(personId, SESSION_DAYS)
  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  })
}
