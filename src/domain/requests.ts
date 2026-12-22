import { database, transaction } from '../db/database.js'
import { isRestricted, type Visibility } from './access.js'
import { fixedTitleOf, getBoardOrThrow, takeNextNumber } from './boards.js'
import { emitRequestEvent } from './events.js'
import { getPerson } from './people.js'
import { detachChangedRecords } from './record-fields.js'
import type {
  Activity,
  ActivityKind,
  Attachment,
  Priority,
  Request,
  RequestEventName,
  Resolution,
  SlackThread,
  Stage,
  UnreadableFile,
  Voice,
} from './types.js'

interface RequestRow {
  id: string
  data: string
}

interface ActivityRow {
  id: number
  request_id: string
  kind: ActivityKind
  at: string
  actor_id: string | null
  voice: Voice | null
  origin: Activity['origin'] | null
  slack_ts: string | null
  data: string
}

function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    requestId: row.request_id,
    kind: row.kind,
    at: row.at,
    actorId: row.actor_id ?? undefined,
    voice: row.voice ?? undefined,
    origin: row.origin ?? undefined,
    slackTs: row.slack_ts ?? undefined,
    data: JSON.parse(row.data) as Record<string, unknown>,
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function save(request: Request): void {
  database()
    .prepare(
      `INSERT INTO requests (id, board_id, number, stage, owner_id, requester_id, slack_channel, slack_thread_ts, data, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET board_id = excluded.board_id, stage = excluded.stage, owner_id = excluded.owner_id,
         slack_channel = excluded.slack_channel, slack_thread_ts = excluded.slack_thread_ts, data = excluded.data,
         updated_at = excluded.updated_at, closed_at = excluded.closed_at`,
    )
    .run(
      request.id,
      request.boardId,
      request.number,
      request.stage,
      request.ownerId ?? null,
      request.requesterId,
      request.slack?.channel ?? null,
      request.slack?.threadTs ?? null,
      JSON.stringify(request),
      request.createdAt,
      request.updatedAt,
      request.closedAt ?? null,
    )
}

export function insertActivity(input: Omit<Activity, 'id'>): Activity | undefined {
  const row = database()
    .prepare(
      `INSERT INTO activities (request_id, kind, at, actor_id, voice, origin, slack_ts, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING *`,
    )
    .get(
      input.requestId,
      input.kind,
      input.at,
      input.actorId ?? null,
      input.voice ?? null,
      input.origin ?? null,
      input.slackTs ?? null,
      JSON.stringify(input.data),
    ) as ActivityRow | undefined
  return row ? toActivity(row) : undefined
}

function emit(name: RequestEventName, request: Request, activity?: Activity, actorId?: string): void {
  emitRequestEvent({ name, request, activity, actorId })
}

export interface CreateRequestInput {
  boardId: string
  title: string
  summary?: string
  description?: string
  type?: string
  priority?: Priority
  fields?: Record<string, string>
  requesterId: string
  ownerId?: string
  slack?: SlackThread
  attachments?: Attachment[]
  origin?: Activity['origin']
  externalReference?: ExternalReference
  now?: string
}

export interface ExternalReference {
  origin: string
  reference: string
}

export function findRequestByExternalReference(reference: ExternalReference): Request | undefined {
  const row = database()
    .prepare(
      `SELECT requests.id, requests.data FROM external_references
       JOIN requests ON requests.id = external_references.request_id
       WHERE external_references.origin = ? AND external_references.reference = ?`,
    )
    .get(reference.origin, reference.reference) as RequestRow | undefined
  return row ? (JSON.parse(row.data) as Request) : undefined
}

export function createRequestOnce(input: CreateRequestInput & { externalReference: ExternalReference }): {
  request: Request
  created: boolean
} {
  const existing = findRequestByExternalReference(input.externalReference)
  if (existing) return { request: existing, created: false }
  try {
    return { request: createRequest(input), created: true }
  } catch (error) {
    const raced = findRequestByExternalReference(input.externalReference)
    if (raced) return { request: raced, created: false }
    throw error
  }
}

export function createRequest(input: CreateRequestInput): Request {
  const board = getBoardOrThrow(input.boardId)
  const title = fixedTitleOf(board, input.type, getPerson(input.requesterId)?.name) ?? input.title
  const at = input.now ?? nowIso()
  const request = transaction(database(), () => {
    const number = takeNextNumber(board.id)
    const created: Request = {
      id: `${board.prefix}${number}`,
      boardId: board.id,
      number,
      title,
      summary: input.summary ?? title,
      description: input.description ?? '',
      stage: 'new',
      type: input.type,
      priority: input.priority ?? 'medium',
      fields: input.fields ?? {},
      requesterId: input.requesterId,
      ownerId: input.ownerId,
      slack: input.slack,
      ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
      stageSince: at,
      lastVoice: 'requester',
      lastVoiceAt: at,
      createdAt: at,
      updatedAt: at,
    }
    save(created)
    if (input.externalReference) {
      database()
        .prepare(
          'INSERT INTO external_references (origin, reference, request_id, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(input.externalReference.origin, input.externalReference.reference, created.id, at)
    }
    insertActivity({
      requestId: created.id,
      kind: 'created',
      at,
      actorId: input.requesterId,
      voice: 'requester',
      origin: input.origin ?? 'board',
      data: { title: created.title },
    })
    return created
  })
  emit('request.created', request, undefined, input.requesterId)
  return request
}

export function saveImportedRequest(
  request: Request,
  activities: Omit<Activity, 'id' | 'requestId'>[],
): void {
  transaction(database(), () => {
    save(request)
    for (const activity of activities) insertActivity({ ...activity, requestId: request.id })
  })
}

export function getRequest(id: string): Request | undefined {
  const row = database().prepare('SELECT id, data FROM requests WHERE id = ?').get(id) as
    | RequestRow
    | undefined
  return row ? (JSON.parse(row.data) as Request) : undefined
}

export function getRequestOrThrow(id: string): Request {
  const request = getRequest(id)
  if (!request) throw new Error(`request not found: ${id}`)
  return request
}

export function findRequestBySlackThread(channel: string, threadTs: string): Request | undefined {
  const row = database()
    .prepare('SELECT id, data FROM requests WHERE slack_channel = ? AND slack_thread_ts = ?')
    .get(channel, threadTs) as RequestRow | undefined
  return row ? (JSON.parse(row.data) as Request) : undefined
}

export interface ListRequestsFilter {
  boardId?: string
  stage?: Stage
  ownerId?: string
  requesterId?: string
  open?: boolean
  closedSince?: string
  visibleTo?: Visibility
  limit?: number
}

export function listRequests(filter: ListRequestsFilter = {}): Request[] {
  const where: string[] = []
  const params: (string | number)[] = []
  if (filter.boardId) {
    where.push('board_id = ?')
    params.push(filter.boardId)
  }
  if (filter.stage) {
    where.push('stage = ?')
    params.push(filter.stage)
  }
  if (filter.ownerId) {
    where.push('owner_id = ?')
    params.push(filter.ownerId)
  }
  if (filter.requesterId) {
    where.push('requester_id = ?')
    params.push(filter.requesterId)
  }
  if (filter.open === true) where.push("stage != 'done'")
  if (filter.open === false) where.push("stage = 'done'")
  if (filter.closedSince) {
    where.push('(closed_at IS NULL OR closed_at >= ?)')
    params.push(filter.closedSince)
  }
  if (filter.visibleTo && filter.visibleTo.hiddenBoardIds.length > 0) {
    const { hiddenBoardIds, personId } = filter.visibleTo
    where.push(`(board_id NOT IN (${hiddenBoardIds.map(() => '?').join(', ')}) OR requester_id = ?)`)
    params.push(...hiddenBoardIds, personId ?? '')
  }
  const sql = `SELECT id, data FROM requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`
  params.push(filter.limit ?? 500)
  const rows = database()
    .prepare(sql)
    .all(...params) as unknown as RequestRow[]
  return rows.map((row) => JSON.parse(row.data) as Request)
}

export function listActivities(requestId: string): Activity[] {
  const rows = database()
    .prepare('SELECT * FROM activities WHERE request_id = ? ORDER BY id')
    .all(requestId) as unknown as ActivityRow[]
  return rows.map(toActivity)
}

function update(id: string, change: (request: Request) => Request): Request {
  const next = change(getRequestOrThrow(id))
  save(next)
  return next
}

export function addMessage(input: {
  requestId: string
  text: string
  voice: Voice
  actorId?: string
  origin: NonNullable<Activity['origin']>
  slackTs?: string
  attachments?: Attachment[]
  unreadableFiles?: UnreadableFile[]
  summoned?: boolean
  at?: string
}): Activity | undefined {
  const at = input.at ?? nowIso()
  const activity = insertActivity({
    requestId: input.requestId,
    kind: 'message',
    at,
    actorId: input.actorId,
    voice: input.voice,
    origin: input.origin,
    slackTs: input.slackTs,
    data: {
      text: input.text,
      attachments: input.attachments ?? [],
      ...(input.unreadableFiles && input.unreadableFiles.length > 0
        ? { unreadableFiles: input.unreadableFiles }
        : {}),
      ...(input.summoned ? { summoned: true } : {}),
    },
  })
  if (!activity) return undefined
  const request = update(input.requestId, (current) => ({
    ...current,
    lastVoice: input.voice,
    lastVoiceAt: at,
    updatedAt: at,
  }))
  emit('request.commented', request, activity, input.actorId)
  return activity
}

export function addInternalNote(requestId: string, text: string, actorId?: string): Activity | undefined {
  return insertActivity({
    requestId,
    kind: 'internal_note',
    at: nowIso(),
    actorId,
    origin: 'board',
    data: { text },
  })
}

export function changeStage(input: {
  requestId: string
  stage: Stage
  resolution?: Resolution
  actorId?: string
  origin?: Activity['origin']
  reason?: string
}): Request {
  const at = nowIso()
  const before = getRequestOrThrow(input.requestId)
  if (before.stage === input.stage && before.resolution === input.resolution) return before
  const request = update(input.requestId, (current) => ({
    ...current,
    stage: input.stage,
    resolution: input.stage === 'done' ? (input.resolution ?? 'resolved') : undefined,
    stageSince: at,
    updatedAt: at,
    closedAt: input.stage === 'done' ? at : undefined,
  }))
  const activity = insertActivity({
    requestId: request.id,
    kind: 'stage_changed',
    at,
    actorId: input.actorId,
    origin: input.origin ?? 'board',
    data: { from: before.stage, to: request.stage, resolution: request.resolution, reason: input.reason },
  })
  emit(
    request.stage === 'done' ? 'request.closed' : 'request.status_changed',
    request,
    activity,
    input.actorId,
  )
  return request
}

export function assignOwner(input: {
  requestId: string
  ownerId: string | undefined
  actorId?: string
  origin?: Activity['origin']
  reason?: string
}): Request {
  const at = nowIso()
  const before = getRequestOrThrow(input.requestId)
  if (before.ownerId === input.ownerId) return before
  const request = update(input.requestId, (current) => ({
    ...current,
    ownerId: input.ownerId,
    updatedAt: at,
  }))
  const activity = insertActivity({
    requestId: request.id,
    kind: 'owner_changed',
    at,
    actorId: input.actorId,
    origin: input.origin ?? 'board',
    data: { from: before.ownerId, to: input.ownerId, ...(input.reason ? { reason: input.reason } : {}) },
  })
  emit('request.assigned', request, activity, input.actorId)
  return request
}

export interface FieldChange {
  key: string
  from: string
  to: string
}

function wakingChanges(before: Request, after: Request): FieldChange[] {
  return getBoardOrThrow(after.boardId)
    .settings.fields.filter((field) => field.wakesAgent)
    .map(({ key }) => ({ key, from: before.fields[key] ?? '', to: after.fields[key] ?? '' }))
    .filter((change) => change.from !== change.to)
}

export function updateDetails(input: {
  requestId: string
  title?: string
  summary?: string
  description?: string
  type?: string
  priority?: Priority
  fields?: Record<string, string>
  actorId?: string
  origin?: Activity['origin']
}): Request {
  const at = nowIso()
  const before = getRequestOrThrow(input.requestId)
  const request = update(input.requestId, (current) => ({
    ...current,
    title: input.title ?? current.title,
    summary: input.summary ?? current.summary,
    description: input.description ?? current.description,
    type: input.type ?? current.type,
    priority: input.priority ?? current.priority,
    fields: input.fields
      ? {
          ...current.fields,
          ...detachChangedRecords(
            getBoardOrThrow(current.boardId).settings.fields,
            current.fields,
            input.fields,
          ),
        }
      : current.fields,
    updatedAt: at,
  }))
  const waking = wakingChanges(before, request)
  const activity = insertActivity({
    requestId: request.id,
    kind: 'fields_changed',
    at,
    actorId: input.actorId,
    origin: input.origin ?? 'board',
    data: {
      title: input.title,
      type: input.type,
      priority: input.priority,
      fields: input.fields,
      ...(waking.length > 0 ? { changes: waking } : {}),
    },
  })
  if (waking.length > 0) emit('request.field_changed', request, activity, input.actorId)
  return request
}

export function recordHandoff(input: {
  requestId: string
  title: string
  diagnosis: string
  prompt?: string
  actorId?: string
  origin?: Activity['origin']
}): Activity | undefined {
  const request = getRequestOrThrow(input.requestId)
  const activity = insertActivity({
    requestId: request.id,
    kind: 'handoff',
    at: nowIso(),
    actorId: input.actorId,
    origin: input.origin ?? 'agent',
    data: { title: input.title, diagnosis: input.diagnosis, prompt: input.prompt },
  })
  emit('request.handed_off', request, activity, input.actorId)
  return activity
}

export function moveToBoard(input: {
  requestId: string
  boardId: string
  actorId?: string
  reason?: string
}): Request {
  const original = getRequestOrThrow(input.requestId)
  const target = getBoardOrThrow(input.boardId)
  const leavesThread = isRestricted(target) || isRestricted(getBoardOrThrow(original.boardId))
  const at = nowIso()
  const moved = transaction(database(), () => {
    const number = takeNextNumber(target.id)
    const next: Request = {
      ...original,
      id: `${target.prefix}${number}`,
      boardId: target.id,
      number,
      stage: 'new',
      resolution: undefined,
      ownerId: undefined,
      slack: leavesThread ? undefined : original.slack,
      stageSince: at,
      updatedAt: at,
      closedAt: undefined,
      movedFrom: original.id,
    }
    const closedOriginal: Request = {
      ...original,
      stage: 'done',
      resolution: 'resolved',
      slack: undefined,
      closedAt: at,
      updatedAt: at,
    }
    save(closedOriginal)
    save(next)
    insertActivity({
      requestId: original.id,
      kind: 'moved',
      at,
      actorId: input.actorId,
      origin: 'board',
      data: { to: next.id, reason: input.reason },
    })
    insertActivity({
      requestId: next.id,
      kind: 'moved',
      at,
      actorId: input.actorId,
      origin: 'board',
      data: { from: original.id, reason: input.reason },
    })
    return next
  })
  emit('request.created', moved, undefined, input.actorId)
  return moved
}

export function bindSlackThread(requestId: string, slack: SlackThread): Request | undefined {
  const current = getRequest(requestId)
  if (!current || current.slack) return undefined
  const next: Request = { ...current, slack }
  save(next)
  return next
}

export function setActivityAttachments(activityId: number, attachments: Attachment[]): void {
  const row = database().prepare('SELECT data FROM activities WHERE id = ?').get(activityId) as
    | { data: string }
    | undefined
  if (!row) return
  const data = JSON.parse(row.data) as Record<string, unknown>
  const current = Array.isArray(data.attachments) ? (data.attachments as Attachment[]) : []
  database()
    .prepare('UPDATE activities SET data = ? WHERE id = ?')
    .run(JSON.stringify({ ...data, attachments: [...current, ...attachments] }), activityId)
}

export function getActivity(requestId: string, activityId: number): Activity | undefined {
  const row = database()
    .prepare('SELECT * FROM activities WHERE request_id = ? AND id = ?')
    .get(requestId, activityId) as ActivityRow | undefined
  return row ? toActivity(row) : undefined
}

export type BoardReactions = Record<string, string[]>

export function boardReactions(activity: Activity): BoardReactions {
  return (activity.data.reactions ?? {}) as BoardReactions
}

export function setBoardReaction(activity: Activity, name: string, personId: string, on: boolean): Activity {
  const reactions = { ...boardReactions(activity) }
  const people = (reactions[name] ?? []).filter((id) => id !== personId)
  if (on) people.push(personId)
  if (people.length > 0) reactions[name] = people
  else delete reactions[name]
  const data = { ...activity.data, reactions }
  database().prepare('UPDATE activities SET data = ? WHERE id = ?').run(JSON.stringify(data), activity.id)
  return { ...activity, data }
}

export function setActivitySlackTs(activityId: number, slackTs: string): boolean {
  try {
    const result = database()
      .prepare('UPDATE activities SET slack_ts = ? WHERE id = ? AND slack_ts IS NULL')
      .run(slackTs, activityId)
    return Number(result.changes) > 0
  } catch {
    return false
  }
}
