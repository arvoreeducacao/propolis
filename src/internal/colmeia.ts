import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { database } from '../db/database.js'
import { restrictedBoardIds } from '../domain/access.js'
import { getBoard } from '../domain/boards.js'
import { listRequests } from '../domain/requests.js'
import type { Stage } from '../domain/types.js'
import { turnOf } from '../rules/turns.js'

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

interface WorkTaskRow {
  title: string
  initiative: string
  done_at: string
  pull_request_url: string | null
}

interface WorkRequestRow {
  board: string
  number: number
  data: string
  closed_at: string
}

export interface ColmeiaWork {
  tasks: { title: string; initiative: string; doneAt: string; pullRequestUrl: string | null }[]
  requests: { board: string; number: number; title: string; closedAt: string }[]
}

const WORK_LIMIT = 100
const DAY = /^\d{4}-\d{2}-\d{2}$/

function titleOf(data: string): string {
  try {
    const parsed = JSON.parse(data) as { title?: unknown }
    return typeof parsed.title === 'string' ? parsed.title.slice(0, 200) : ''
  } catch {
    return ''
  }
}

export function colmeiaWorkOf(email: string, from: string, to: string): ColmeiaWork {
  const since = `${from}T00:00:00.000Z`
  const until = `${to}T23:59:59.999Z`
  const owner = `SELECT id FROM people WHERE lower(email) = lower(?)`
  const tasks = database()
    .prepare(
      `SELECT t.title AS title, i.name AS initiative, t.updated_at AS done_at, t.pull_request_url AS pull_request_url
       FROM initiative_tasks t JOIN initiatives i ON i.id = t.initiative_id
       WHERE t.status = 'done' AND t.owner_id IN (${owner}) AND t.updated_at >= ? AND t.updated_at <= ?
       ORDER BY t.updated_at DESC LIMIT ${WORK_LIMIT}`,
    )
    .all(email, since, until) as unknown as WorkTaskRow[]
  const restricted = restrictedBoardIds()
  const openToAll = restricted.length > 0 ? `AND b.id NOT IN (${restricted.map(() => '?').join(', ')})` : ''
  const requests = database()
    .prepare(
      `SELECT b.name AS board, r.number AS number, r.data AS data, r.closed_at AS closed_at
       FROM requests r JOIN boards b ON b.id = r.board_id
       WHERE r.stage = 'done' AND r.owner_id IN (${owner}) AND r.closed_at >= ? AND r.closed_at <= ? ${openToAll}
       ORDER BY r.closed_at DESC LIMIT ${WORK_LIMIT}`,
    )
    .all(email, since, until, ...restricted) as unknown as WorkRequestRow[]
  return {
    tasks: tasks.map((row) => ({
      title: row.title,
      initiative: row.initiative,
      doneAt: row.done_at,
      pullRequestUrl: row.pull_request_url,
    })),
    requests: requests.map((row) => ({
      board: row.board,
      number: row.number,
      title: titleOf(row.data),
      closedAt: row.closed_at,
    })),
  }
}

export interface ColmeiaOwnRequest {
  id: string
  url: string
  title: string
  stage: Stage
  stageLabel: string | null
  waitingOnYou: boolean
  createdAt: string
  updatedAt: string
}

const OWN_REQUESTS_LIMIT = 50

export function openRequestsAskedBy(email: string, boardId: string, baseUrl: string): ColmeiaOwnRequest[] {
  const people = database()
    .prepare('SELECT id FROM people WHERE lower(email) = lower(?)')
    .all(email) as unknown as { id: string }[]
  const stages = getBoard(boardId)?.settings.stages
  return people
    .flatMap(({ id: personId }) =>
      listRequests({ boardId, requesterId: personId, open: true, limit: OWN_REQUESTS_LIMIT }).map(
        (request) => ({
          id: request.id,
          url: `${baseUrl}/r/${encodeURIComponent(request.id)}`,
          title: request.title.slice(0, 200),
          stage: request.stage,
          stageLabel: stages?.find((stage) => stage.key === request.stage)?.label ?? null,
          waitingOnYou: turnOf(request, personId, { pendingApprovers: [] })?.reason === 'your_reply',
          createdAt: request.createdAt,
          updatedAt: request.updatedAt,
        }),
      ),
    )
    .sort((one, other) => other.updatedAt.localeCompare(one.updatedAt))
    .slice(0, OWN_REQUESTS_LIMIT)
}

export function colmeiaRoutes(config: { baseUrl: string }): Hono {
  const app = new Hono()
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  app.get('/users', (c) => {
    if (!colmeiaKeyMatches(c.req.header('x-api-key'))) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    return c.json({ users: listColmeiaUsers() })
  })
  app.get('/work', (c) => {
    if (!colmeiaKeyMatches(c.req.header('x-api-key'))) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    const email = c.req.query('email')?.trim() ?? ''
    const from = c.req.query('from') ?? ''
    const to = c.req.query('to') ?? ''
    if (!email.includes('@') || email.length > 320 || !DAY.test(from) || !DAY.test(to) || from > to) {
      return c.json({ error: 'invalid_input' }, 400)
    }
    return c.json(colmeiaWorkOf(email, from, to))
  })
  app.get('/requests', (c) => {
    if (!colmeiaKeyMatches(c.req.header('x-api-key'))) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    const email = c.req.query('email')?.trim() ?? ''
    const boardId = c.req.query('board') ?? ''
    if (!email.includes('@') || email.length > 320 || boardId.length === 0) {
      return c.json({ error: 'invalid_input' }, 400)
    }
    const board = getBoard(boardId)
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    return c.json({
      board: {
        name: board.name,
        description: board.description,
        newRequestUrl: `${baseUrl}/b/${encodeURIComponent(board.id)}/new`,
      },
      requests: openRequestsAskedBy(email, board.id, baseUrl),
    })
  })
  return app
}
