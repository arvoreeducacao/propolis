import { type Context, Hono } from 'hono'
import type { z } from 'zod'
import { mediaType } from '../agents/attachments.js'
import { agentCall, agentHeaders } from '../agents/dispatcher.js'
import { agentFetch, endpointRefusal } from '../agents/endpoint-guard.js'
import { type AuthEnv, requirePerson } from '../auth/session.js'
import type { Config } from '../config.js'
import {
  activitiesForRequester,
  boardForRequester,
  isRestricted,
  managesBoard,
  managesRequest,
  readsRequest,
  requestFor,
  visibilityOf,
} from '../domain/access.js'
import { type ApiToken, issueApiToken, listApiTokens, revokeApiToken } from '../domain/api-tokens.js'
import { fixedTitleOf, getBoard, listBoards, updateBoard } from '../domain/boards.js'
import { DATE_FORMAT_HINT, isDateValue } from '../domain/dates.js'
import { fieldApplies, listIssueTexts, MAX_FIELD_LENGTH } from '../domain/field-rules.js'
import { getPerson, listPeople } from '../domain/people.js'
import { findRecords, RecordSourceError } from '../domain/records.js'
import {
  addInternalNote,
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getActivity,
  getRequest,
  listActivities,
  listRequests,
  moveToBoard,
  updateDetails,
} from '../domain/requests.js'
import type { Attachment, Board, BoardSettings, Person, Request, Stage } from '../domain/types.js'
import { STAGES } from '../domain/types.js'
import { mineTurns, myTurnCount } from '../rules/turns.js'
import { MAX_CARD_IMAGES } from '../slack/card.js'
import { slackDirectory, slackErrorCode } from '../slack/directory.js'
import { slackFileStore, type UploadedImage } from '../slack/files.js'
import { react, requestReactions, takesReactions } from '../slack/reactions.js'
import { initiativeRoutes } from './initiatives-api.js'
import {
  boardPatchSchema,
  boardSettingsSchema,
  createRequestSchema,
  messageSchema,
  moveSchema,
  ownerSchema,
  patchRequestSchema,
  reactionSchema,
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
  creating: boolean,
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
    if (value !== '' && definition.kind === 'date' && !isDateValue(value)) {
      issues.push(`fields.${key}: must be a date as ${DATE_FORMAT_HINT}`)
    }
    if (value !== '' && definition.kind === 'list') {
      issues.push(...listIssueTexts(definition, value).map((issue) => `fields.${issue}`))
    } else if (value.length > MAX_FIELD_LENGTH) {
      issues.push(`fields.${key}: must have at most ${MAX_FIELD_LENGTH} characters`)
    }
  }
  if (creating) {
    for (const definition of board.settings.fields) {
      const value = fields?.[definition.key]
      if (fieldApplies(definition, board.settings.fields, type, fields ?? {})) {
        if (definition.required && !value) issues.push(`fields.${definition.key}: required`)
      } else if (value) {
        issues.push(`fields.${definition.key}: does not apply to this request`)
      }
    }
  }
  return issues
}

function matchesQuery(request: Request, query: string): boolean {
  const needle = query.toLowerCase()
  return [request.title, request.summary, request.id].some((value) => value.toLowerCase().includes(needle))
}

function boardFor(board: Board, person: Person) {
  const canManage = managesBoard(board, person.id)
  return { ...(canManage ? board : boardForRequester(board)), restricted: isRestricted(board), canManage }
}

function readableRequest(id: string, person: Person): Request | undefined {
  const request = getRequest(id)
  return request && readsRequest(request, person.id) ? request : undefined
}

function managesToken(token: ApiToken, person: Person): boolean {
  const board = token.boardId ? getBoard(token.boardId) : undefined
  return !board || managesBoard(board, person.id)
}

function accessIssues(board: Board, next: BoardSettings, person: Person): string[] {
  if (!isRestricted(board)) {
    return next.access ? ['access: a board is restricted only when it is created'] : []
  }
  if (!next.access) return ['access: a restricted board cannot be opened']
  const issues = next.access.members
    .filter((personId) => !getPerson(personId))
    .map((personId) => `access.members: unknown person ${personId}`)
  const members = new Set(next.access.members)
  if (!members.has(person.id)) issues.push('access.members: you cannot remove yourself')
  for (const personId of board.settings.access?.members ?? []) {
    if (members.has(personId)) continue
    if (listRequests({ boardId: board.id, ownerId: personId, open: true, limit: 1 }).length > 0) {
      issues.push(`access.members: ${getPerson(personId)?.name ?? personId} still owns open requests`)
    }
  }
  return issues
}

const RESTRICTED_BOARD = { error: 'restricted_board' }

async function channelIssues(board: Board, next: BoardSettings): Promise<string[]> {
  const channelId = next.inputs.slackChannelId
  if (!isRestricted(board) || !channelId || channelId === board.settings.inputs.slackChannelId) return []
  const channels = await slackDirectory()
    ?.channels()
    .catch(() => undefined)
  return channels?.find((channel) => channel.id === channelId)?.isPrivate
    ? []
    : ['inputs.slackChannelId: a restricted board takes only a private channel that the app is in']
}

function boardCounts(person: Person) {
  const open = listRequests({ open: true, visibleTo: visibilityOf(person.id), limit: 10_000 })
  const perBoard = new Map<string, number>()
  for (const request of open) perBoard.set(request.boardId, (perBoard.get(request.boardId) ?? 0) + 1)
  return { perBoard, mine: myTurnCount(mineTurns(person.id)) }
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return c.req.json().catch(() => undefined)
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_UPLOAD_BODY_BYTES = MAX_CARD_IMAGES * MAX_IMAGE_BYTES + 1024 * 1024
const MAX_SERVED_IMAGE_BYTES = 25 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

interface CreateBody {
  body: unknown
  images: File[]
  issues: string[]
}

function imageName(file: File, index: number): string {
  const base = file.name.split(/[\\/]/).pop()?.trim() ?? ''
  return Array.from(base || `image-${index + 1}`)
    .slice(0, 120)
    .join('')
}

async function readCreateBody(c: {
  req: {
    header(name: string): string | undefined
    json(): Promise<unknown>
    parseBody(options: { all: true }): Promise<Record<string, unknown>>
  }
}): Promise<CreateBody> {
  const contentType = c.req.header('content-type') ?? ''
  if (!contentType.startsWith('multipart/form-data'))
    return { body: await readJson(c), images: [], issues: [] }
  if (Number(c.req.header('content-length') ?? 0) > MAX_UPLOAD_BODY_BYTES) {
    return { body: undefined, images: [], issues: ['images: too large'] }
  }
  const form = await c.req.parseBody({ all: true }).catch(() => undefined)
  if (!form) return { body: undefined, images: [], issues: ['body: invalid form'] }
  let body: unknown
  try {
    body = typeof form.request === 'string' ? JSON.parse(form.request) : undefined
  } catch {
    body = undefined
  }
  const raw = form.images
  const images = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter(
    (item): item is File => item instanceof File,
  )
  const issues: string[] = []
  if (images.length > MAX_CARD_IMAGES) issues.push(`images: at most ${MAX_CARD_IMAGES} images`)
  for (const image of images) {
    if (!IMAGE_TYPES.has(image.type))
      issues.push(`images: ${imageName(image, 0)} is not a PNG, JPEG, GIF or WebP image`)
    else if (image.size > MAX_IMAGE_BYTES) issues.push(`images: ${imageName(image, 0)} is larger than 10 MB`)
  }
  return { body, images, issues }
}

export function apiRoutes(config: Config): Hono<AuthEnv> {
  const api = new Hono<AuthEnv>()

  api.get('/config', (c) =>
    c.json({
      locale: process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en',
      mcpUrl: `${config.baseUrl.replace(/\/$/, '')}/mcp`,
      imageUploads: Boolean(slackFileStore()),
    }),
  )

  api.use('*', requirePerson)

  api.get('/me', (c) => {
    const person = c.get('person')
    return c.json({ ...publicPerson(person), slackConnected: Boolean(person.slackUserId) })
  })

  api.get('/boards', (c) => {
    const person = c.get('person')
    const { perBoard, mine } = boardCounts(person)
    return c.json({
      boards: listBoards().map((board) => ({
        ...boardFor(board, person),
        openCount: perBoard.get(board.id) ?? 0,
      })),
      mine,
    })
  })

  api.get('/boards/:id', (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    return c.json(boardFor(board, c.get('person')))
  })

  api.get('/boards/:id/fields/:key/records', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    if (!managesBoard(board, c.get('person').id)) return c.json(RESTRICTED_BOARD, 403)
    const field = board.settings.fields.find((candidate) => candidate.key === c.req.param('key'))
    if (field?.kind !== 'record') return c.json({ error: 'not_a_record_field' }, 404)
    const query = c.req.query('q')?.trim() ?? ''
    if (query.length < 2) return c.json([])
    try {
      return c.json(await findRecords(field, query.slice(0, 120), board.settings.fields))
    } catch (error) {
      if (error instanceof RecordSourceError) return c.json({ error: 'source_unavailable' }, 502)
      throw error
    }
  })

  api.put('/boards/:id/settings', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const person = c.get('person')
    if (!managesBoard(board, person.id)) return c.json(RESTRICTED_BOARD, 403)
    const parsed = parse(boardSettingsSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_settings', issues: parsed.issues }, 400)
    const refused = [
      ...accessIssues(board, parsed.data, person),
      ...(await channelIssues(board, parsed.data)),
    ]
    if (refused.length) return c.json({ error: 'invalid_settings', issues: refused }, 400)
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
    if (!managesBoard(board, c.get('person').id)) return c.json(RESTRICTED_BOARD, 403)
    const parsed = parse(boardPatchSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_board', issues: parsed.issues }, 400)
    return c.json(updateBoard(board.id, parsed.data))
  })

  api.post('/boards/:id/agent/test', async (c) => {
    const board = getBoard(c.req.param('id'))
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    if (!managesBoard(board, c.get('person').id)) return c.json(RESTRICTED_BOARD, 403)
    const agent = board.settings.agent
    if (!agent?.endpoint) return c.json({ error: 'agent_not_configured' }, 400)
    try {
      const call = agentCall(agent, {
        text: 'ping',
        thread: `${board.id}:ping`,
        metadata: { event: 'ping', boardId: board.id },
      })
      const response = await agentFetch(call.url, {
        method: 'POST',
        headers: agentHeaders(agent, `${board.id}:ping:${Date.now()}`),
        body: JSON.stringify(call.body),
        signal: AbortSignal.timeout(8000),
        redirect: 'manual',
      })
      return c.json({ ok: response.status >= 200 && response.status < 300, status: response.status })
    } catch (error) {
      const refusal = endpointRefusal(error)
      return c.json({ ok: false, status: 0, ...(refusal ? { error: refusal } : {}) })
    }
  })

  api.get('/mine', (c) => c.json(mineTurns(c.get('person').id)))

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
      visibleTo: visibilityOf(person.id),
      limit: query ? 10_000 : undefined,
    })
    if (query) requests = requests.filter((request) => matchesQuery(request, query))
    return c.json(requests.map((request) => requestFor(request, person.id)))
  })

  api.get('/requests/:id', (c) => {
    const person = c.get('person')
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const board = getBoard(request.boardId)
    const canManage = managesRequest(request, person.id)
    const activities = listActivities(request.id)
    const origin = request.movedFrom ? readableRequest(request.movedFrom, person) : undefined
    return c.json({
      request: requestFor(request, person.id),
      activities: canManage ? activities : activitiesForRequester(activities),
      board: board && boardFor(board, person),
      canManage,
      movedFrom: origin ? { id: origin.id, boardId: origin.boardId, title: origin.title } : undefined,
    })
  })

  api.post('/requests', async (c) => {
    const person = c.get('person')
    const input = await readCreateBody(c)
    if (input.issues.length) return c.json({ error: 'invalid_request', issues: input.issues }, 400)
    const parsed = parse(createRequestSchema, input.body)
    if (!parsed.ok) return c.json({ error: 'invalid_request', issues: parsed.issues }, 400)
    const board = getBoard(parsed.data.boardId)
    if (!board) return c.json({ error: 'board_not_found' }, 404)
    const { fields, type } = parsed.data
    const title = fixedTitleOf(board, type) ?? parsed.data.title
    const issues = [...(title ? [] : ['title: required']), ...validateFields(board, type, fields, true)]
    if (!title || issues.length) return c.json({ error: 'invalid_request', issues }, 400)
    const store = slackFileStore()
    if (input.images.length > 0 && !store) return c.json({ error: 'image_uploads_unavailable' }, 400)
    let attachments: Request['attachments']
    if (store && input.images.length > 0) {
      const files: UploadedImage[] = await Promise.all(
        input.images.map(async (image, index) => ({
          name: imageName(image, index),
          data: new Uint8Array(await image.arrayBuffer()),
        })),
      )
      try {
        attachments = await store.upload(board.id, files)
      } catch (error) {
        console.error('could not store the request images', error instanceof Error ? error.message : error)
        return c.json({ error: 'image_upload_failed' }, 502)
      }
    }
    const request = createRequest({
      ...parsed.data,
      title,
      attachments,
      requesterId: person.id,
      origin: 'board',
    })
    return c.json(requestFor(request, person.id), 201)
  })

  const serveImage = async (c: Context, request: Request | undefined, attachment: Attachment | undefined) => {
    const store = slackFileStore()
    if (!request || !attachment || !store) return c.json({ error: 'attachment_not_found' }, 404)
    const type = mediaType(attachment)
    if (!IMAGE_TYPES.has(type)) return c.json({ error: 'not_an_image' }, 415)
    const data = await store.download(request.boardId, attachment.url, MAX_SERVED_IMAGE_BYTES)
    if (!data) return c.json({ error: 'attachment_unavailable' }, 502)
    return c.body(new Uint8Array(data), 200, {
      'content-type': type,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    })
  }

  api.get('/requests/:id/attachments/:index', async (c) => {
    const request = readableRequest(c.req.param('id'), c.get('person'))
    return serveImage(c, request, request?.attachments?.[Number(c.req.param('index'))])
  })

  api.get('/requests/:id/messages/:activityId/attachments/:index', async (c) => {
    const request = readableRequest(c.req.param('id'), c.get('person'))
    const activity = request && getActivity(request.id, Number(c.req.param('activityId')))
    const attachments =
      activity?.kind === 'message' && Array.isArray(activity.data.attachments)
        ? (activity.data.attachments as Attachment[])
        : []
    return serveImage(c, request, attachments[Number(c.req.param('index'))])
  })

  api.get('/requests/:id/reactions', async (c) => {
    const request = readableRequest(c.req.param('id'), c.get('person'))
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    return c.json(await requestReactions(request, c.get('person').id))
  })

  api.post('/requests/:id/messages/:activityId/reactions', async (c) => {
    const person = c.get('person')
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(reactionSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_reaction', issues: parsed.issues }, 400)
    const activity = getActivity(request.id, Number(c.req.param('activityId')))
    if (!activity || !takesReactions(activity)) return c.json({ error: 'message_not_found' }, 404)
    await react({ request, activity, personId: person.id, ...parsed.data })
    return c.json(await requestReactions(request, person.id))
  })

  api.post('/requests/:id/messages', async (c) => {
    const person = c.get('person')
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    const parsed = parse(messageSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_message', issues: parsed.issues }, 400)
    if (parsed.data.internal && !managesRequest(request, person.id)) return c.json(RESTRICTED_BOARD, 403)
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
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    if (!managesRequest(request, person.id)) return c.json(RESTRICTED_BOARD, 403)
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
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    if (!managesRequest(request, person.id)) return c.json(RESTRICTED_BOARD, 403)
    const parsed = parse(ownerSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_owner', issues: parsed.issues }, 400)
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId))
      return c.json({ error: 'person_not_found' }, 400)
    if (parsed.data.ownerId && !managesRequest(request, parsed.data.ownerId))
      return c.json({ error: 'owner_not_member' }, 400)
    return c.json(
      assignOwner({ requestId: request.id, ownerId: parsed.data.ownerId ?? undefined, actorId: person.id }),
    )
  })

  api.patch('/requests/:id', async (c) => {
    const person = c.get('person')
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    if (!managesRequest(request, person.id)) return c.json(RESTRICTED_BOARD, 403)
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
    const request = readableRequest(c.req.param('id'), person)
    if (!request) return c.json({ error: 'request_not_found' }, 404)
    if (!managesRequest(request, person.id)) return c.json(RESTRICTED_BOARD, 403)
    const parsed = parse(moveSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_move', issues: parsed.issues }, 400)
    const target = getBoard(parsed.data.boardId)
    if (!target) return c.json({ error: 'board_not_found' }, 404)
    if (!managesBoard(target, person.id)) return c.json(RESTRICTED_BOARD, 403)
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
      const hidden = new Set(
        listBoards()
          .filter((board) => !managesBoard(board, c.get('person').id))
          .map((board) => board.settings.inputs.slackChannelId),
      )
      const channels = (await directory.channels()).filter((channel) => !hidden.has(channel.id))
      return c.json({ available: true, channels })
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

  api.get('/tokens', (c) => c.json(listApiTokens().filter((token) => managesToken(token, c.get('person')))))

  api.post('/tokens', async (c) => {
    const parsed = parse(tokenSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_token', issues: parsed.issues }, 400)
    const board = parsed.data.boardId ? getBoard(parsed.data.boardId) : undefined
    if (parsed.data.boardId && !board) return c.json({ error: 'board_not_found' }, 404)
    if (board && !managesBoard(board, c.get('person').id)) return c.json(RESTRICTED_BOARD, 403)
    return c.json(issueApiToken(parsed.data), 201)
  })

  api.delete('/tokens/:id', (c) => {
    const id = c.req.param('id')
    const person = c.get('person')
    const known = listApiTokens().find((token) => token.id === id && !token.revokedAt)
    if (!known || !managesToken(known, person)) return c.json({ error: 'token_not_found' }, 404)
    revokeApiToken(id)
    return c.body(null, 204)
  })

  api.route('/', initiativeRoutes())

  api.all('*', (c) => c.json({ error: 'not_found' }, 404))
  return api
}
