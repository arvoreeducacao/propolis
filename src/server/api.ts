import { Hono } from 'hono'
import type { z } from 'zod'
import { type AuthEnv, requirePerson } from '../auth/session.js'
import type { Config } from '../config.js'
import { issueApiToken, listApiTokens, revokeApiToken } from '../domain/api-tokens.js'
import { getBoard, listBoards, updateBoard } from '../domain/boards.js'
import { getPerson, listPeople } from '../domain/people.js'
import { slackDirectory, slackErrorCode } from '../slack/directory.js'
import {
  addInternalNote,
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getRequest,
  listActivities,
  listRequests,
  moveToBoard,
  updateDetails,
} from '../domain/requests.js'
import type { Board, Person, Request, Stage } from '../domain/types.js'
import { STAGES } from '../domain/types.js'
import {
  boardPatchSchema,
  boardSettingsSchema,
  createRequestSchema,
  messageSchema,
  moveSchema,
  ownerSchema,
  patchRequestSchema,
  resolvePeopleSchema,
  stageSchema,
  tokenSchema,
} from './schemas.js'

type Validation<T> = { ok: true; data: T } | { ok: false; issues: string[] }

function parse<S extends z.ZodType>(schema: S, value: unknown): Validation<z.infer<S>> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, data: result.data }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
  }
}

function publicPerson(person: Person) {
  return {
    id: person.id,
    name: person.name,
    email: person.email,
    avatarUrl: person.avatarUrl,
    slackUserId: person.slackUserId,
  }
}

function validateFields(
  board: Board,
  type: string | undefined,
  fields: Record<string, string> | undefined,
  requireAll: boolean,
) {
  const issues: string[] = []
  if (type !== undefined && !board.settings.types.some((candidate) => candidate.key === type)) {
    issues.push(`type: unknown type ${type}`)
  }
  const definitions = new Map(board.settings.fields.map((field) => [field.key, field]))
  for (const [key, value] of Object.entries(fields ?? {})) {
    const definition = definitions.get(key)
    if (!definition) {
      issues.push(`fields.${key}: unknown field`)
      continue
    }
    if (
      value !== '' &&
      definition.kind === 'select' &&
      !definition.options?.some((option) => option.value === value)
    ) {
      issues.push(`fields.${key}: unknown option ${value}`)
    }
  }
  if (requireAll) {
    for (const definition of board.settings.fields) {
      if (definition.required && !fields?.[definition.key]) issues.push(`fields.${definition.key}: required`)
    }
  }
  return issues
}

function matchesQuery(request: Request, query: string): boolean {
  const needle = query.toLowerCase()
  return [request.title, request.summary, request.id].some((value) => value.toLowerCase().includes(needle))
}

function boardCounts(person: Person) {
  const open = listRequests({ open: true, limit: 10_000 })
  const perBoard = new Map<string, number>()
  for (const request of open) perBoard.set(request.boardId, (perBoard.get(request.boardId) ?? 0) + 1)
  const mine = open.filter(
    (request) => request.ownerId === person.id || request.requesterId === person.id,
  ).length
  return { perBoard, mine }
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return c.req.json().catch(() => undefined)
}

export function apiRoutes(config: Config): Hono<AuthEnv> {
  const api = new Hono<AuthEnv>()

  api.get('/config', (c) =>
    c.json({
      locale: process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en',
      mcpUrl: `${config.baseUrl.replace(/\/$/, '')}/mcp`,
    }),
  )

  api.use('*', requirePerson)

  api.get('/me', (c) => {
    const person = c.get('person')
    return c.json({ ...publicPerson(person), slackConnected: Boolean(person.slackUserId) })
  })

  api.get('/boards', (c) => {
    const { perBoard, mine } = boardCounts(c.get('person'))
    return c.json({
      boards: listBoards().map((board) => ({ ...board, openCount: perBoard.get(board.id) ?? 0 })),
      mine,
    })
  })

  api.get('/boards/:id', (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    return c.json(board)
  })

  api.put('/boards/:id/settings', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const parsed = parse(boardSettingsSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_settings', issues: parsed.issues }, 400)
    const unknownPeople = parsed.data.rotation.filter((member) => !getPerson(member.personId))
    if (unknownPeople.length) {
      return c.json(
        {
          error: 'invalid_settings',
          issues: unknownPeople.map((member) => `rotation: unknown person ${member.personId}`),
        },
        400,
      )
    }
    return c.json(updateBoard(board.id, { settings: parsed.data }))
  })

  api.patch('/boards/:id', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const parsed = parse(boardPatchSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_board', issues: parsed.issues }, 400)
    return c.json(updateBoard(board.id, parsed.data))
  })

  api.post('/boards/:id/agent/test', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const agent = board.settings.agent
    if (!agent?.endpoint) return c.json({ error: 'agent_not_configured' }, 400)
    const token = agent.tokenEnv ? process.env[agent.tokenEnv] : undefined
    try {
      const response = await fetch(agent.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': `${board.id}:ping:${Date.now()}`,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          text: 'ping',
          threadKey: `${board.id}:ping`,
          metadata: { event: 'ping', boardId: board.id },
        }),
        signal: AbortSignal.timeout(8000),
        redirect: 'manual',
      })
      return c.json({ ok: response.status >= 200 && response.status < 300, status: response.status })
    } catch {
      return c.json({ ok: false, status: 0 })
    }
  })

  api.get('/requests', (c) => {
    const person = c.get('person')
    const stage = c.req.query('stage')
    if (stage && !(STAGES as readonly string[]).includes(stage))
      return c.json({ error: 'invalid_stage' }, 400)
    const open = c.req.query('open')
    const owner = c.req.query('owner')
    const requester = c.req.query('requester')
    const query = c.req.query('q')?.trim()
    const closedSince = c.req.query('closedSince')
    let requests = listRequests({
      boardId: c.req.query('board') || undefined,
      stage: stage as Stage | undefined,
      ownerId: owner === 'me' ? person.id : owner || undefined,
      requesterId: requester === 'me' ? person.id : requester || undefined,
      open: open === 'true' ? true : open === 'false' ? false : undefined,
      closedSince: closedSince || undefined,
      limit: query ? 10_000 : undefined,
    })
    if (query) requests = requests.filter((request) => matchesQuery(request, query))
    return c.json(requests)
  })

  api.get('/requests/:id', (c) => {
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const board = getBoard(request.boardId)
    const origin = request.movedFrom ? getRequest(request.movedFrom) : undefined
    return c.json({
      request,
      activities: listActivities(request.id),
      board,
      movedFrom: origin ? { id: origin.id, boardId: origin.boardId, title: origin.title } : undefined,
    })
  })

  api.post('/requests', async (c) => {
    const person = c.get('person')
    const parsed = parse(createRequestSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_request', issues: parsed.issues }, 400)
    const board = getBoard(parsed.data.boardId)
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const issues = validateFields(board, parsed.data.type, parsed.data.fields, true)
    if (issues.length) return c.json({ error: 'invalid_request', issues }, 400)
    const request = createRequest({ ...parsed.data, requesterId: person.id, origin: 'board' })
    return c.json(request, 201)
  })

  api.post('/requests/:id/messages', async (c) => {
    const person = c.get('person')
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(messageSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_message', issues: parsed.issues }, 400)
    const activity = parsed.data.internal
      ? addInternalNote(request.id, parsed.data.text, person.id)
      : addMessage({
          requestId: request.id,
          text: parsed.data.text,
          voice: request.requesterId === person.id ? 'requester' : 'team',
          actorId: person.id,
          origin: 'board',
        })
    return c.json(activity, 201)
  })

  api.post('/requests/:id/stage', async (c) => {
    const person = c.get('person')
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(stageSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_stage', issues: parsed.issues }, 400)
    return c.json(
      changeStage({
        requestId: request.id,
        stage: parsed.data.stage,
        resolution: parsed.data.resolution,
        actorId: person.id,
      }),
    )
  })

  api.post('/requests/:id/owner', async (c) => {
    const person = c.get('person')
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(ownerSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_owner', issues: parsed.issues }, 400)
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId))
      return c.json({ error: 'person_not_found' }, 400)
    return c.json(
      assignOwner({ requestId: request.id, ownerId: parsed.data.ownerId ?? undefined, actorId: person.id }),
    )
  })

  api.patch('/requests/:id', async (c) => {
    const person = c.get('person')
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(patchRequestSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_request', issues: parsed.issues }, 400)
    const board = getBoard(request.boardId)
    if (board) {
      const issues = validateFields(board, parsed.data.type, parsed.data.fields, false)
      if (issues.length) return c.json({ error: 'invalid_request', issues }, 400)
    }
    return c.json(updateDetails({ requestId: request.id, ...parsed.data, actorId: person.id }))
  })

  api.post('/requests/:id/move', async (c) => {
    const person = c.get('person')
    const request = getRequest(c.req.param('id'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(moveSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_move', issues: parsed.issues }, 400)
    if (!getBoard(parsed.data.boardId)) return c.json({ error: 'board_not_found' }, 404)
    if (parsed.data.boardId === request.boardId) return c.json({ error: 'same_board' }, 400)
    return c.json(
      moveToBoard({
        requestId: request.id,
        boardId: parsed.data.boardId,
        actorId: person.id,
        reason: parsed.data.reason,
      }),
    )
  })

  api.get('/people', (c) => c.json(listPeople().map(publicPerson)))

  api.post('/people/resolve', async (c) => {
    const parsed = parse(resolvePeopleSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_people', issues: parsed.issues }, 400)
    const directory = slackDirectory()
    const people = directory
      ? await directory.resolve(parsed.data.ids)
      : parsed.data.ids.map((id) => getPerson(id)).filter((person): person is Person => Boolean(person))
    return c.json(people.map(publicPerson))
  })

  api.get('/slack/channels', async (c) => {
    const directory = slackDirectory()
    if (!directory) return c.json({ available: false, reason: 'slack_disabled', channels: [] })
    try {
      return c.json({ available: true, channels: await directory.channels() })
    } catch (error) {
      return c.json({ available: false, reason: slackErrorCode(error), channels: [] })
    }
  })

  api.get('/slack/members', async (c) => {
    const directory = slackDirectory()
    if (!directory) return c.json({ available: false, reason: 'slack_disabled', members: [] })
    try {
      const members = await directory.members()
      return c.json({
        available: true,
        members: members.map((member) => ({
          slackUserId: member.slackUserId,
          name: member.name,
          avatarUrl: member.avatarUrl,
        })),
      })
    } catch (error) {
      return c.json({ available: false, reason: slackErrorCode(error), members: [] })
    }
  })

  api.get('/tokens', (c) => c.json(listApiTokens()))

  api.post('/tokens', async (c) => {
    const parsed = parse(tokenSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_token', issues: parsed.issues }, 400)
    if (parsed.data.boardId && !getBoard(parsed.data.boardId))
      return c.json({ error: 'board_not_found' }, 404)
    return c.json(issueApiToken(parsed.data), 201)
  })

  api.delete('/tokens/:id', (c) => {
    const id = c.req.param('id')
    if (!listApiTokens().some((token) => token.id === id && !token.revokedAt))
      return c.json({ error: 'token_not_found' }, 404)
    revokeApiToken(id)
    return c.body(null, 204)
  })

  api.all('*', (c) => c.json({ error: 'not_found' }, 404))
  return api
}
