import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Config } from '../config.js'
import { isRestricted } from '../domain/access.js'
import { verifyApiToken } from '../domain/api-tokens.js'
import type { Board, BoardIntake } from '../domain/types.js'
import { readSecretEnv } from '../secret-env.js'
import { IntakeError, findIntake, findIntakeByPath, openIntakeRequest } from './intake.js'

const MAX_BODY_BYTES = 64 * 1024

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected))
}

export function intakeAuthorized(board: Board, intake: BoardIntake, header: string | undefined): boolean {
  const raw = header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!raw) return false
  const expected = readSecretEnv('intake', intake.tokenEnv)
  if (expected && sameSecret(raw, expected)) return true
  const token = verifyApiToken(raw)
  if (!token) return false
  return token.boardId ? token.boardId === board.id : !isRestricted(board)
}

function baseUrlOf(config: Config): string {
  return config.baseUrl.endsWith('/') ? config.baseUrl.slice(0, -1) : config.baseUrl
}

async function handle(c: Context, config: Config, target: { board: Board; intake: BoardIntake } | undefined) {
  if (!target) return c.json({ error: 'not_found' }, 404)
  if (!intakeAuthorized(target.board, target.intake, c.req.header('authorization'))) {
    return c.json({ error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' })
  }
  const body = await c.req.json().catch(() => undefined)
  try {
    const result = await openIntakeRequest(target.board, target.intake, body, baseUrlOf(config))
    return c.json(result, result.created ? 201 : 200)
  } catch (error) {
    if (error instanceof IntakeError) {
      return c.json({ error: error.code, fields: error.issues }, error.status)
    }
    console.error('intake failed', error instanceof Error ? error.message : error)
    return c.json({ error: 'intake_failed' }, 500)
  }
}

const limit = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.json({ error: 'body_too_large' }, 413),
})

export function intakeRoutes(config: Config): Hono {
  const app = new Hono()
  app.post('/:boardId/:key', limit, (c) =>
    handle(c, config, findIntake(c.req.param('boardId'), c.req.param('key'))),
  )
  return app
}

export function intakePathRoutes(config: Config): Hono {
  const app = new Hono()
  app.post('*', limit, (c) => handle(c, config, findIntakeByPath(c.req.path)))
  return app
}
