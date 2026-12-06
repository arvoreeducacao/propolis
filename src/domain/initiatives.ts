import { randomUUID } from 'node:crypto'
import { database, transaction } from '../db/database.js'

export const INITIATIVE_STATUSES = ['active', 'archived'] as const
export type InitiativeStatus = (typeof INITIATIVE_STATUSES)[number]

export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const MILESTONE_STATUSES = ['planned', 'on_track', 'at_risk', 'off_track', 'done'] as const
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number]

export const STREAM_COLORS = [
  '#5B7FD6',
  '#D65A44',
  '#3A9D74',
  '#B4741A',
  '#8172D8',
  '#C2588F',
  '#4F9DB0',
  '#9A9AA3',
] as const

export interface InitiativeLink {
  url: string
  title: string
}

export interface ChecklistItem {
  text: string
  done: boolean
}

export interface Initiative {
  id: string
  name: string
  description: string
  startsOn: string
  endsOn: string
  status: InitiativeStatus
  links: InitiativeLink[]
  createdBy?: string
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface Stream {
  id: string
  initiativeId: string
  name: string
  goal: string
  color: string
  position: number
  waitingOn?: string
  atRisk: boolean
}

export interface InitiativeTask {
  id: string
  initiativeId: string
  number: number
  ref: string
  streamId?: string
  title: string
  description: string
  status: TaskStatus
  ownerId?: string
  week?: string
  position: number
  size?: string
  blockedReason?: string
  dependsOn: string
  cautions: string
  stretch: boolean
  pullRequestUrl?: string
  checklist: ChecklistItem[]
  links: InitiativeLink[]
  requestIds: string[]
  createdAt: string
  updatedAt: string
}

export type TaskEventKind =
  | 'created'
  | 'changed'
  | 'edited'
  | 'comment'
  | 'pull_request'
  | 'link_added'
  | 'request_linked'
  | 'request_unlinked'
  | 'checked'

export type TaskEventOrigin = 'board' | 'agent' | 'api' | 'import'

export interface TaskEvent {
  id: number
  taskId: string
  kind: TaskEventKind
  at: string
  actorId?: string
  origin?: TaskEventOrigin
  data: Record<string, unknown>
}

export interface Milestone {
  id: string
  initiativeId?: string
  title: string
  goal: string
  dueOn: string
  ownerId?: string
  status: MilestoneStatus
  notes: string
  url?: string
  createdAt: string
  updatedAt: string
}

export class InitiativeError extends Error {
  code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.code = code
  }
}

export interface Actor {
  actorId?: string
  origin?: TaskEventOrigin
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

function nowIso(): string {
  return new Date().toISOString()
}

export function isDate(value: string): boolean {
  if (!DATE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function requireDate(value: string, field: string): string {
  if (!isDate(value)) throw new InitiativeError('invalid_date', `${field}: expected YYYY-MM-DD, got ${value}`)
  return value
}

export function weekOf(value: string): string {
  const date = new Date(`${requireDate(value, 'week')}T00:00:00Z`)
  const offset = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - offset)
  return date.toISOString().slice(0, 10)
}

export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

function cleanLinks(links: InitiativeLink[] | undefined): InitiativeLink[] {
  return (links ?? [])
    .filter((link) => typeof link.url === 'string' && link.url.trim().length > 0)
    .map((link) => ({ url: link.url.trim(), title: (link.title ?? '').trim() || link.url.trim() }))
}

interface InitiativeRow {
  id: string
  name: string
  description: string
  starts_on: string
  ends_on: string
  status: InitiativeStatus
  links: string
  created_by: string | null
  created_at: string
  updated_at: string
  archived_at: string | null
}

function toInitiative(row: InitiativeRow): Initiative {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    status: row.status,
    links: JSON.parse(row.links) as InitiativeLink[],
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? undefined,
  }
}

export function getInitiative(id: string): Initiative | undefined {
  const row = database().prepare('SELECT * FROM initiatives WHERE id = ?').get(id) as
    | InitiativeRow
    | undefined
  return row ? toInitiative(row) : undefined
}

export function resolveInitiative(reference: string): Initiative | undefined {
  const wanted = reference.trim()
  const direct =
    getInitiative(wanted) ?? getInitiative(wanted.toLowerCase()) ?? getInitiative(slugify(wanted))
  if (direct) return direct
  const lowered = wanted.toLowerCase()
  return listInitiatives().find((initiative) => initiative.name.toLowerCase() === lowered)
}

export function listInitiatives(filter: { status?: InitiativeStatus } = {}): Initiative[] {
  const rows = (filter.status
    ? database()
        .prepare('SELECT * FROM initiatives WHERE status = ? ORDER BY starts_on DESC, name')
        .all(filter.status)
    : database()
        .prepare('SELECT * FROM initiatives ORDER BY status, starts_on DESC, name')
        .all()) as unknown as InitiativeRow[]
  return rows.map(toInitiative)
}

function uniqueInitiativeId(base: string): string {
  const root = base || 'initiative'
  let candidate = root
  let suffix = 2
  while (getInitiative(candidate)) {
    candidate = `${root}-${suffix}`
    suffix += 1
  }
  return candidate
}

export function createInitiative(input: {
  id?: string
  name: string
  description?: string
  startsOn: string
  endsOn: string
  status?: InitiativeStatus
  links?: InitiativeLink[]
  createdBy?: string
  now?: string
}): Initiative {
  const name = input.name.trim()
  if (!name) throw new InitiativeError('invalid_name', 'name is required')
  const startsOn = requireDate(input.startsOn, 'startsOn')
  const endsOn = requireDate(input.endsOn, 'endsOn')
  if (endsOn < startsOn) throw new InitiativeError('invalid_dates', 'endsOn is before startsOn')
  const wanted = input.id ? slugify(input.id) : slugify(name)
  if (input.id && getInitiative(wanted))
    throw new InitiativeError('initiative_exists', `${wanted} already exists`)
  const id = uniqueInitiativeId(wanted)
  const now = input.now ?? nowIso()
  const status = input.status ?? 'active'
  database()
    .prepare(
      `INSERT INTO initiatives (id, name, description, starts_on, ends_on, status, links, created_by, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      name,
      input.description ?? '',
      startsOn,
      endsOn,
      status,
      JSON.stringify(cleanLinks(input.links)),
      input.createdBy ?? null,
      now,
      now,
      status === 'archived' ? now : null,
    )
  return getInitiative(id) as Initiative
}

export function updateInitiative(
  id: string,
  patch: {
    name?: string
    description?: string
    startsOn?: string
    endsOn?: string
    status?: InitiativeStatus
    links?: InitiativeLink[]
  },
): Initiative {
  const current = getInitiative(id)
  if (!current) throw new InitiativeError('initiative_not_found', `initiative not found: ${id}`)
  const next: Initiative = {
    ...current,
    name: patch.name === undefined ? current.name : patch.name.trim() || current.name,
    description: patch.description ?? current.description,
    startsOn: patch.startsOn === undefined ? current.startsOn : requireDate(patch.startsOn, 'startsOn'),
    endsOn: patch.endsOn === undefined ? current.endsOn : requireDate(patch.endsOn, 'endsOn'),
    status: patch.status ?? current.status,
    links: patch.links === undefined ? current.links : cleanLinks(patch.links),
    updatedAt: nowIso(),
  }
  if (next.endsOn < next.startsOn) throw new InitiativeError('invalid_dates', 'endsOn is before startsOn')
  const archivedAt = next.status === 'archived' ? (current.archivedAt ?? next.updatedAt) : undefined
  database()
    .prepare(
      `UPDATE initiatives SET name = ?, description = ?, starts_on = ?, ends_on = ?, status = ?, links = ?, updated_at = ?, archived_at = ?
       WHERE id = ?`,
    )
    .run(
      next.name,
      next.description,
      next.startsOn,
      next.endsOn,
      next.status,
      JSON.stringify(next.links),
      next.updatedAt,
      archivedAt ?? null,
      id,
    )
  return getInitiative(id) as Initiative
}

interface StreamRow {
  id: string
  initiative_id: string
  name: string
  goal: string
  color: string
  position: number
  waiting_on: string | null
  at_risk: number
}

function toStream(row: StreamRow): Stream {
  return {
    id: row.id,
    initiativeId: row.initiative_id,
    name: row.name,
    goal: row.goal,
    color: row.color,
    position: row.position,
    waitingOn: row.waiting_on ?? undefined,
    atRisk: row.at_risk === 1,
  }
}

export function listStreams(initiativeId: string): Stream[] {
  const rows = database()
    .prepare('SELECT * FROM initiative_streams WHERE initiative_id = ? ORDER BY position, name')
    .all(initiativeId) as unknown as StreamRow[]
  return rows.map(toStream)
}

export function getStream(id: string): Stream | undefined {
  const row = database().prepare('SELECT * FROM initiative_streams WHERE id = ?').get(id) as
    | StreamRow
    | undefined
  return row ? toStream(row) : undefined
}

export function resolveStream(initiativeId: string, reference: string): Stream | undefined {
  const wanted = reference.trim().toLowerCase()
  return listStreams(initiativeId).find(
    (stream) => stream.id === reference || stream.name.toLowerCase() === wanted,
  )
}

const HEX = /^#[0-9a-fA-F]{6}$/

export function addStream(
  initiativeId: string,
  input: {
    name: string
    goal?: string
    color?: string
    waitingOn?: string
    atRisk?: boolean
    position?: number
  },
): Stream {
  if (!getInitiative(initiativeId))
    throw new InitiativeError('initiative_not_found', `initiative not found: ${initiativeId}`)
  const name = input.name.trim()
  if (!name) throw new InitiativeError('invalid_name', 'stream name is required')
  const existing = listStreams(initiativeId)
  const color =
    input.color && HEX.test(input.color)
      ? input.color
      : (STREAM_COLORS[existing.length % STREAM_COLORS.length] as string)
  const stream: Stream = {
    id: randomUUID(),
    initiativeId,
    name,
    goal: input.goal ?? '',
    color,
    position: input.position ?? existing.length,
    waitingOn: input.waitingOn?.trim() || undefined,
    atRisk: input.atRisk ?? false,
  }
  database()
    .prepare(
      `INSERT INTO initiative_streams (id, initiative_id, name, goal, color, position, waiting_on, at_risk)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      stream.id,
      initiativeId,
      stream.name,
      stream.goal,
      stream.color,
      stream.position,
      stream.waitingOn ?? null,
      stream.atRisk ? 1 : 0,
    )
  return stream
}

export function updateStream(
  id: string,
  patch: { name?: string; goal?: string; color?: string; waitingOn?: string | null; atRisk?: boolean },
): Stream {
  const current = getStream(id)
  if (!current) throw new InitiativeError('stream_not_found', `stream not found: ${id}`)
  const next: Stream = {
    ...current,
    name: patch.name === undefined ? current.name : patch.name.trim() || current.name,
    goal: patch.goal ?? current.goal,
    color: patch.color && HEX.test(patch.color) ? patch.color : current.color,
    waitingOn: patch.waitingOn === undefined ? current.waitingOn : patch.waitingOn?.trim() || undefined,
    atRisk: patch.atRisk ?? current.atRisk,
  }
  database()
    .prepare(
      'UPDATE initiative_streams SET name = ?, goal = ?, color = ?, waiting_on = ?, at_risk = ? WHERE id = ?',
    )
    .run(next.name, next.goal, next.color, next.waitingOn ?? null, next.atRisk ? 1 : 0, id)
  return next
}

interface TaskRow {
  id: string
  initiative_id: string
  number: number
  stream_id: string | null
  title: string
  description: string
  status: TaskStatus
  owner_id: string | null
  week: string | null
  position: number
  size: string | null
  blocked_reason: string | null
  depends_on: string
  cautions: string
  stretch: number
  pull_request_url: string | null
  checklist: string
  links: string
  created_at: string
  updated_at: string
}

function requestIdsFor(taskIds: string[]): Map<string, string[]> {
  const result = new Map<string, string[]>()
  if (taskIds.length === 0) return result
  const placeholders = taskIds.map(() => '?').join(', ')
  const rows = database()
    .prepare(
      `SELECT task_id, request_id FROM initiative_task_requests WHERE task_id IN (${placeholders}) ORDER BY created_at`,
    )
    .all(...taskIds) as { task_id: string; request_id: string }[]
  for (const row of rows) {
    const list = result.get(row.task_id) ?? []
    list.push(row.request_id)
    result.set(row.task_id, list)
  }
  return result
}

function toTask(row: TaskRow, requestIds: string[]): InitiativeTask {
  return {
    id: row.id,
    initiativeId: row.initiative_id,
    number: row.number,
    ref: `T-${row.number}`,
    streamId: row.stream_id ?? undefined,
    title: row.title,
    description: row.description,
    status: row.status,
    ownerId: row.owner_id ?? undefined,
    week: row.week ?? undefined,
    position: row.position,
    size: row.size ?? undefined,
    blockedReason: row.blocked_reason ?? undefined,
    dependsOn: row.depends_on,
    cautions: row.cautions,
    stretch: row.stretch === 1,
    pullRequestUrl: row.pull_request_url ?? undefined,
    checklist: JSON.parse(row.checklist) as ChecklistItem[],
    links: JSON.parse(row.links) as InitiativeLink[],
    requestIds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toTasks(rows: TaskRow[]): InitiativeTask[] {
  const requests = requestIdsFor(rows.map((row) => row.id))
  return rows.map((row) => toTask(row, requests.get(row.id) ?? []))
}

export function parseTaskNumber(reference: string | number): number | undefined {
  if (typeof reference === 'number')
    return Number.isInteger(reference) && reference > 0 ? reference : undefined
  const match = reference.trim().match(/^(?:T-?)?(\d+)$/i)
  return match ? Number(match[1]) : undefined
}

export function getTaskById(id: string): InitiativeTask | undefined {
  const row = database().prepare('SELECT * FROM initiative_tasks WHERE id = ?').get(id) as TaskRow | undefined
  return row ? toTasks([row])[0] : undefined
}

export function getTask(initiativeId: string, reference: string | number): InitiativeTask | undefined {
  const number = parseTaskNumber(reference)
  if (number === undefined) return undefined
  const row = database()
    .prepare('SELECT * FROM initiative_tasks WHERE initiative_id = ? AND number = ?')
    .get(initiativeId, number) as TaskRow | undefined
  return row ? toTasks([row])[0] : undefined
}

export function listTasks(
  filter: {
    initiativeId?: string
    ownerId?: string
    status?: TaskStatus
    week?: string
    open?: boolean
  } = {},
): InitiativeTask[] {
  const clauses: string[] = []
  const params: string[] = []
  if (filter.initiativeId) {
    clauses.push('initiative_id = ?')
    params.push(filter.initiativeId)
  }
  if (filter.ownerId) {
    clauses.push('owner_id = ?')
    params.push(filter.ownerId)
  }
  if (filter.status) {
    clauses.push('status = ?')
    params.push(filter.status)
  }
  if (filter.week) {
    clauses.push('week = ?')
    params.push(weekOf(filter.week))
  }
  if (filter.open === true) clauses.push("status <> 'done'")
  if (filter.open === false) clauses.push("status = 'done'")
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = database()
    .prepare(
      `SELECT * FROM initiative_tasks ${where} ORDER BY initiative_id, week IS NULL, week, position, number`,
    )
    .all(...params) as unknown as TaskRow[]
  return toTasks(rows)
}

interface EventRow {
  id: number
  task_id: string
  kind: TaskEventKind
  at: string
  actor_id: string | null
  origin: TaskEventOrigin | null
  data: string
}

export function insertTaskEvent(input: Omit<TaskEvent, 'id'>): TaskEvent {
  const row = database()
    .prepare(
      'INSERT INTO initiative_task_events (task_id, kind, at, actor_id, origin, data) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    )
    .get(
      input.taskId,
      input.kind,
      input.at,
      input.actorId ?? null,
      input.origin ?? null,
      JSON.stringify(input.data),
    )
  return { ...input, id: Number(row?.id) }
}

export function listTaskEvents(taskId: string): TaskEvent[] {
  const rows = database()
    .prepare('SELECT * FROM initiative_task_events WHERE task_id = ? ORDER BY at, id')
    .all(taskId) as unknown as EventRow[]
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    at: row.at,
    actorId: row.actor_id ?? undefined,
    origin: row.origin ?? undefined,
    data: JSON.parse(row.data) as Record<string, unknown>,
  }))
}

function record(taskId: string, kind: TaskEventKind, actor: Actor, data: Record<string, unknown>): void {
  insertTaskEvent({ taskId, kind, at: nowIso(), actorId: actor.actorId, origin: actor.origin, data })
}

function requireTask(taskId: string): InitiativeTask {
  const task = getTaskById(taskId)
  if (!task) throw new InitiativeError('task_not_found', `task not found: ${taskId}`)
  return task
}

function checkStatus(status: string): TaskStatus {
  if (!(TASK_STATUSES as readonly string[]).includes(status))
    throw new InitiativeError('invalid_status', `status must be one of ${TASK_STATUSES.join(', ')}`)
  return status as TaskStatus
}

function checkStream(initiativeId: string, streamId: string | undefined): string | undefined {
  if (!streamId) return undefined
  const stream = getStream(streamId)
  if (!stream || stream.initiativeId !== initiativeId)
    throw new InitiativeError('stream_not_found', `stream not found: ${streamId}`)
  return stream.id
}

export interface CreateTaskInput {
  initiativeId: string
  title: string
  description?: string
  streamId?: string
  ownerId?: string
  week?: string
  status?: TaskStatus
  size?: string
  blockedReason?: string
  dependsOn?: string
  cautions?: string
  stretch?: boolean
  pullRequestUrl?: string
  checklist?: ChecklistItem[]
  links?: InitiativeLink[]
  number?: number
  position?: number
  createdAt?: string
  updatedAt?: string
}

export function createTask(input: CreateTaskInput, actor: Actor = {}): InitiativeTask {
  const title = input.title.trim()
  if (!title) throw new InitiativeError('invalid_title', 'title is required')
  const status = checkStatus(input.status ?? 'todo')
  const id = randomUUID()
  return transaction(database(), () => {
    const initiative = database()
      .prepare('SELECT next_number FROM initiatives WHERE id = ?')
      .get(input.initiativeId) as { next_number: number } | undefined
    if (!initiative)
      throw new InitiativeError('initiative_not_found', `initiative not found: ${input.initiativeId}`)
    const streamId = checkStream(input.initiativeId, input.streamId)
    const number = input.number ?? initiative.next_number
    if (getTask(input.initiativeId, number))
      throw new InitiativeError('task_exists', `T-${number} already exists in ${input.initiativeId}`)
    database()
      .prepare('UPDATE initiatives SET next_number = ? WHERE id = ? AND next_number < ?')
      .run(number + 1, input.initiativeId, number + 1)
    const createdAt = input.createdAt ?? nowIso()
    const week = input.week ? weekOf(input.week) : undefined
    const position =
      input.position ??
      (
        database()
          .prepare('SELECT COUNT(*) AS n FROM initiative_tasks WHERE initiative_id = ?')
          .get(input.initiativeId) as { n: number }
      ).n
    database()
      .prepare(
        `INSERT INTO initiative_tasks (id, initiative_id, number, stream_id, title, description, status, owner_id, week, position, size,
           blocked_reason, depends_on, cautions, stretch, pull_request_url, checklist, links, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.initiativeId,
        number,
        streamId ?? null,
        title,
        input.description ?? '',
        status,
        input.ownerId ?? null,
        week ?? null,
        position,
        input.size?.trim() || null,
        input.blockedReason?.trim() || null,
        input.dependsOn ?? '',
        input.cautions ?? '',
        input.stretch ? 1 : 0,
        input.pullRequestUrl?.trim() || null,
        JSON.stringify(
          (input.checklist ?? []).map((item) => ({ text: item.text, done: Boolean(item.done) })),
        ),
        JSON.stringify(cleanLinks(input.links)),
        createdAt,
        input.updatedAt ?? createdAt,
      )
    if (actor.origin !== 'import') record(id, 'created', actor, {})
    return getTaskById(id) as InitiativeTask
  })
}

export interface UpdateTaskInput {
  title?: string
  description?: string
  streamId?: string | null
  ownerId?: string | null
  week?: string | null
  status?: TaskStatus
  size?: string | null
  blockedReason?: string | null
  dependsOn?: string
  cautions?: string
  stretch?: boolean
  pullRequestUrl?: string | null
  position?: number
}

const TRACKED: (keyof InitiativeTask)[] = [
  'title',
  'status',
  'ownerId',
  'week',
  'streamId',
  'size',
  'blockedReason',
  'stretch',
  'dependsOn',
  'cautions',
]

export function updateTask(taskId: string, patch: UpdateTaskInput, actor: Actor = {}): InitiativeTask {
  const current = requireTask(taskId)
  const optional = (value: string | null | undefined, fallback: string | undefined) =>
    value === undefined ? fallback : value === null ? undefined : value.trim() || undefined
  const next: InitiativeTask = {
    ...current,
    title: patch.title === undefined ? current.title : patch.title.trim() || current.title,
    description: patch.description ?? current.description,
    streamId:
      patch.streamId === undefined
        ? current.streamId
        : checkStream(current.initiativeId, patch.streamId ?? undefined),
    ownerId: optional(patch.ownerId, current.ownerId),
    week: patch.week === undefined ? current.week : patch.week === null ? undefined : weekOf(patch.week),
    status: patch.status === undefined ? current.status : checkStatus(patch.status),
    size: optional(patch.size, current.size),
    blockedReason: optional(patch.blockedReason, current.blockedReason),
    dependsOn: patch.dependsOn ?? current.dependsOn,
    cautions: patch.cautions ?? current.cautions,
    stretch: patch.stretch ?? current.stretch,
    pullRequestUrl: optional(patch.pullRequestUrl, current.pullRequestUrl),
    position: patch.position ?? current.position,
    updatedAt: nowIso(),
  }
  return transaction(database(), () => {
    database()
      .prepare(
        `UPDATE initiative_tasks SET title = ?, description = ?, stream_id = ?, owner_id = ?, week = ?, status = ?, size = ?,
           blocked_reason = ?, depends_on = ?, cautions = ?, stretch = ?, pull_request_url = ?, position = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.title,
        next.description,
        next.streamId ?? null,
        next.ownerId ?? null,
        next.week ?? null,
        next.status,
        next.size ?? null,
        next.blockedReason ?? null,
        next.dependsOn,
        next.cautions,
        next.stretch ? 1 : 0,
        next.pullRequestUrl ?? null,
        next.position,
        next.updatedAt,
        taskId,
      )
    for (const field of TRACKED) {
      if (current[field] !== next[field])
        record(taskId, 'changed', actor, { field, from: current[field] ?? null, to: next[field] ?? null })
    }
    if (current.description !== next.description) record(taskId, 'edited', actor, { field: 'description' })
    if (current.pullRequestUrl !== next.pullRequestUrl && next.pullRequestUrl)
      record(taskId, 'pull_request', actor, { url: next.pullRequestUrl })
    return getTaskById(taskId) as InitiativeTask
  })
}

export function commentTask(taskId: string, text: string, actor: Actor = {}): TaskEvent {
  requireTask(taskId)
  const body = text.trim()
  if (!body) throw new InitiativeError('invalid_text', 'text is required')
  return insertTaskEvent({
    taskId,
    kind: 'comment',
    at: nowIso(),
    actorId: actor.actorId,
    origin: actor.origin,
    data: { text: body },
  })
}

function saveJson(taskId: string, column: 'checklist' | 'links', value: unknown): void {
  database()
    .prepare(`UPDATE initiative_tasks SET ${column} = ?, updated_at = ? WHERE id = ?`)
    .run(JSON.stringify(value), nowIso(), taskId)
}

export function addChecklistItem(taskId: string, text: string, actor: Actor = {}): InitiativeTask {
  const task = requireTask(taskId)
  const value = text.trim()
  if (!value) throw new InitiativeError('invalid_text', 'text is required')
  saveJson(taskId, 'checklist', [...task.checklist, { text: value, done: false }])
  record(taskId, 'checked', actor, { text: value, added: true })
  return getTaskById(taskId) as InitiativeTask
}

export function setChecklistItem(
  taskId: string,
  index: number,
  done: boolean,
  actor: Actor = {},
): InitiativeTask {
  const task = requireTask(taskId)
  const item = task.checklist[index]
  if (!item) throw new InitiativeError('item_not_found', `checklist item ${index} not found`)
  if (item.done === done) return task
  const checklist = task.checklist.map((entry, position) => (position === index ? { ...entry, done } : entry))
  saveJson(taskId, 'checklist', checklist)
  record(taskId, 'checked', actor, { text: item.text, done })
  return getTaskById(taskId) as InitiativeTask
}

export function removeChecklistItem(taskId: string, index: number): InitiativeTask {
  const task = requireTask(taskId)
  if (!task.checklist[index]) throw new InitiativeError('item_not_found', `checklist item ${index} not found`)
  saveJson(
    taskId,
    'checklist',
    task.checklist.filter((_, position) => position !== index),
  )
  return getTaskById(taskId) as InitiativeTask
}

export function addTaskLink(taskId: string, link: InitiativeLink, actor: Actor = {}): InitiativeTask {
  const task = requireTask(taskId)
  const [clean] = cleanLinks([link])
  if (!clean) throw new InitiativeError('invalid_url', 'url is required')
  if (task.links.some((existing) => existing.url === clean.url)) return task
  saveJson(taskId, 'links', [...task.links, clean])
  record(taskId, 'link_added', actor, { url: clean.url, title: clean.title })
  return getTaskById(taskId) as InitiativeTask
}

export function removeTaskLink(taskId: string, index: number): InitiativeTask {
  const task = requireTask(taskId)
  if (!task.links[index]) throw new InitiativeError('link_not_found', `link ${index} not found`)
  saveJson(
    taskId,
    'links',
    task.links.filter((_, position) => position !== index),
  )
  return getTaskById(taskId) as InitiativeTask
}

export function linkRequest(
  taskId: string,
  requestId: string,
  actor: Actor = {},
  at?: string,
): InitiativeTask {
  const task = requireTask(taskId)
  if (task.requestIds.includes(requestId)) return task
  database()
    .prepare('INSERT INTO initiative_task_requests (task_id, request_id, created_at) VALUES (?, ?, ?)')
    .run(taskId, requestId, at ?? nowIso())
  if (actor.origin !== 'import') record(taskId, 'request_linked', actor, { requestId })
  return getTaskById(taskId) as InitiativeTask
}

export function unlinkRequest(taskId: string, requestId: string, actor: Actor = {}): InitiativeTask {
  const task = requireTask(taskId)
  if (!task.requestIds.includes(requestId)) return task
  database()
    .prepare('DELETE FROM initiative_task_requests WHERE task_id = ? AND request_id = ?')
    .run(taskId, requestId)
  record(taskId, 'request_unlinked', actor, { requestId })
  return getTaskById(taskId) as InitiativeTask
}

export function tasksForRequest(requestId: string): InitiativeTask[] {
  const rows = database()
    .prepare(
      `SELECT t.* FROM initiative_tasks t JOIN initiative_task_requests r ON r.task_id = t.id WHERE r.request_id = ?
       ORDER BY t.initiative_id, t.number`,
    )
    .all(requestId) as unknown as TaskRow[]
  return toTasks(rows)
}

interface MilestoneRow {
  id: string
  initiative_id: string | null
  title: string
  goal: string
  due_on: string
  owner_id: string | null
  status: MilestoneStatus
  notes: string
  url: string | null
  created_at: string
  updated_at: string
}

function toMilestone(row: MilestoneRow): Milestone {
  return {
    id: row.id,
    initiativeId: row.initiative_id ?? undefined,
    title: row.title,
    goal: row.goal,
    dueOn: row.due_on,
    ownerId: row.owner_id ?? undefined,
    status: row.status,
    notes: row.notes,
    url: row.url ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function checkMilestoneStatus(status: string): MilestoneStatus {
  if (!(MILESTONE_STATUSES as readonly string[]).includes(status))
    throw new InitiativeError('invalid_status', `status must be one of ${MILESTONE_STATUSES.join(', ')}`)
  return status as MilestoneStatus
}

export function getMilestone(id: string): Milestone | undefined {
  const row = database().prepare('SELECT * FROM milestones WHERE id = ?').get(id) as MilestoneRow | undefined
  return row ? toMilestone(row) : undefined
}

export function listMilestones(
  filter: { initiativeId?: string; from?: string; to?: string } = {},
): Milestone[] {
  const clauses: string[] = []
  const params: string[] = []
  if (filter.initiativeId) {
    clauses.push('(initiative_id = ? OR initiative_id IS NULL)')
    params.push(filter.initiativeId)
  }
  if (filter.from) {
    clauses.push('due_on >= ?')
    params.push(requireDate(filter.from, 'from'))
  }
  if (filter.to) {
    clauses.push('due_on <= ?')
    params.push(requireDate(filter.to, 'to'))
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = database()
    .prepare(`SELECT * FROM milestones ${where} ORDER BY due_on, title`)
    .all(...params) as unknown as MilestoneRow[]
  return rows.map(toMilestone)
}

export function createMilestone(input: {
  id?: string
  initiativeId?: string
  title: string
  goal?: string
  dueOn: string
  ownerId?: string
  status?: MilestoneStatus
  notes?: string
  url?: string
  now?: string
}): Milestone {
  const title = input.title.trim()
  if (!title) throw new InitiativeError('invalid_title', 'title is required')
  if (input.initiativeId && !getInitiative(input.initiativeId))
    throw new InitiativeError('initiative_not_found', `initiative not found: ${input.initiativeId}`)
  const id = input.id ?? randomUUID()
  const now = input.now ?? nowIso()
  database()
    .prepare(
      `INSERT INTO milestones (id, initiative_id, title, goal, due_on, owner_id, status, notes, url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.initiativeId ?? null,
      title,
      input.goal ?? '',
      requireDate(input.dueOn, 'dueOn'),
      input.ownerId ?? null,
      checkMilestoneStatus(input.status ?? 'planned'),
      input.notes ?? '',
      input.url?.trim() || null,
      now,
      now,
    )
  return getMilestone(id) as Milestone
}

export function updateMilestone(
  id: string,
  patch: {
    title?: string
    goal?: string
    dueOn?: string
    ownerId?: string | null
    status?: MilestoneStatus
    notes?: string
    url?: string | null
  },
): Milestone {
  const current = getMilestone(id)
  if (!current) throw new InitiativeError('milestone_not_found', `milestone not found: ${id}`)
  const next: Milestone = {
    ...current,
    title: patch.title === undefined ? current.title : patch.title.trim() || current.title,
    goal: patch.goal ?? current.goal,
    dueOn: patch.dueOn === undefined ? current.dueOn : requireDate(patch.dueOn, 'dueOn'),
    ownerId: patch.ownerId === undefined ? current.ownerId : (patch.ownerId ?? undefined),
    status: patch.status === undefined ? current.status : checkMilestoneStatus(patch.status),
    notes: patch.notes ?? current.notes,
    url: patch.url === undefined ? current.url : patch.url?.trim() || undefined,
    updatedAt: nowIso(),
  }
  database()
    .prepare(
      'UPDATE milestones SET title = ?, goal = ?, due_on = ?, owner_id = ?, status = ?, notes = ?, url = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      next.title,
      next.goal,
      next.dueOn,
      next.ownerId ?? null,
      next.status,
      next.notes,
      next.url ?? null,
      next.updatedAt,
      id,
    )
  return next
}

export function initiativeCounts(): Map<string, { open: number; total: number }> {
  const rows = database()
    .prepare(
      `SELECT initiative_id, COUNT(*) AS total, SUM(CASE WHEN status <> 'done' THEN 1 ELSE 0 END) AS open
       FROM initiative_tasks GROUP BY initiative_id`,
    )
    .all() as { initiative_id: string; total: number; open: number }[]
  return new Map(rows.map((row) => [row.initiative_id, { open: row.open ?? 0, total: row.total }]))
}
