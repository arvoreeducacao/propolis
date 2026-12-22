import { Hono } from 'hono'
import { z } from 'zod'
import type { AuthEnv } from '../auth/session.js'
import { readsRequest, taskEventsFor, taskFor } from '../domain/access.js'
import {
  addChecklistItem,
  addStream,
  addTaskLink,
  commentTask,
  createInitiative,
  createMilestone,
  createTask,
  getInitiative,
  getMilestone,
  getTask,
  INITIATIVE_STATUSES,
  type Initiative,
  InitiativeError,
  type InitiativeTask,
  initiativeCounts,
  linkRequest,
  listInitiatives,
  listMilestones,
  listStreams,
  listTaskEvents,
  listTasks,
  MILESTONE_STATUSES,
  removeChecklistItem,
  removeTaskLink,
  setChecklistItem,
  TASK_STATUSES,
  type TaskEvent,
  unlinkRequest,
  updateInitiative,
  updateMilestone,
  updateStream,
  updateTask,
} from '../domain/initiatives.js'
import { getPerson } from '../domain/people.js'
import { getRequest } from '../domain/requests.js'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const link = z.object({ url: z.string().trim().min(1).max(2000), title: z.string().max(300).optional() })
const optionalText = (max: number) => z.string().max(max).nullable().optional()

const createInitiativeSchema = z.object({
  id: z.string().max(60).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(100_000).optional(),
  startsOn: date,
  endsOn: date,
})

const patchInitiativeSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(100_000).optional(),
  startsOn: date.optional(),
  endsOn: date.optional(),
  status: z.enum(INITIATIVE_STATUSES).optional(),
  links: z.array(link).max(100).optional(),
})

const streamSchema = z.object({
  name: z.string().trim().min(1).max(80),
  goal: z.string().max(2000).optional(),
  color: z.string().optional(),
})

const patchStreamSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  goal: z.string().max(2000).optional(),
  color: z.string().optional(),
  waitingOn: optionalText(300),
  atRisk: z.boolean().optional(),
})

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(50_000).optional(),
  streamId: z.string().optional(),
  ownerId: z.string().optional(),
  week: date.optional(),
  status: z.enum(TASK_STATUSES).optional(),
  size: z.string().max(40).optional(),
})

const patchTaskSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(50_000).optional(),
  streamId: z.string().nullable().optional(),
  ownerId: z.string().nullable().optional(),
  week: date.nullable().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  size: optionalText(40),
  blockedReason: optionalText(2000),
  dependsOn: z.string().max(5000).optional(),
  cautions: z.string().max(5000).optional(),
  stretch: z.boolean().optional(),
  pullRequestUrl: optionalText(2000),
})

const commentSchema = z.object({ text: z.string().trim().min(1).max(10_000) })
const checklistAddSchema = z.object({ text: z.string().trim().min(1).max(500) })
const checklistSetSchema = z.object({ done: z.boolean() })
const requestLinkSchema = z.object({ requestId: z.string().trim().min(1).max(60) })

const createMilestoneSchema = z.object({
  initiativeId: z.string().optional(),
  title: z.string().trim().min(1).max(200),
  goal: z.string().max(5000).optional(),
  dueOn: date,
  ownerId: z.string().optional(),
  status: z.enum(MILESTONE_STATUSES).optional(),
  notes: z.string().max(20_000).optional(),
  url: z.string().max(2000).optional(),
})

const patchMilestoneSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  goal: z.string().max(5000).optional(),
  dueOn: date.optional(),
  ownerId: z.string().nullable().optional(),
  status: z.enum(MILESTONE_STATUSES).optional(),
  notes: z.string().max(20_000).optional(),
  url: optionalText(2000),
})

type Validation<T> = { ok: true; data: T } | { ok: false; issues: string[] }

function parse<S extends z.ZodType>(schema: S, value: unknown): Validation<z.infer<S>> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, data: result.data }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
  }
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return c.req.json().catch(() => undefined)
}

const NOT_FOUND = new Set([
  'initiative_not_found',
  'task_not_found',
  'stream_not_found',
  'milestone_not_found',
  'item_not_found',
  'link_not_found',
])

function failure(error: unknown): { body: { error: string; issues?: string[] }; status: 400 | 404 | 409 } {
  if (error instanceof InitiativeError) {
    const status = NOT_FOUND.has(error.code) ? 404 : error.code.endsWith('_exists') ? 409 : 400
    return { body: { error: error.code, issues: [error.message] }, status }
  }
  throw error
}

export function requestSummary(id: string, personId: string) {
  const request = getRequest(id)
  if (!request || !readsRequest(request, personId)) return { id, missing: true as const }
  return {
    id: request.id,
    boardId: request.boardId,
    title: request.title,
    stage: request.stage,
    ownerId: request.ownerId,
  }
}

const readsAs = (personId: string) => (requestId: string) => {
  const request = getRequest(requestId)
  return !request || readsRequest(request, personId)
}

function withCounts(initiative: Initiative, counts: ReturnType<typeof initiativeCounts>) {
  const count = counts.get(initiative.id) ?? { open: 0, total: 0 }
  return { ...initiative, openCount: count.open, taskCount: count.total }
}

export function initiativeRoutes(): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>()

  const loadInitiative = (id: string) => getInitiative(id)
  const loadTask = (initiativeId: string, number: string): InitiativeTask | undefined =>
    getTask(initiativeId, number)
  const actor = (personId: string) => ({ actorId: personId, origin: 'board' as const })

  routes.get('/initiatives', (c) => {
    const counts = initiativeCounts()
    return c.json(listInitiatives().map((initiative) => withCounts(initiative, counts)))
  })

  routes.post('/initiatives', async (c) => {
    const parsed = parse(createInitiativeSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_initiative', issues: parsed.issues }, 400)
    try {
      return c.json(createInitiative({ ...parsed.data, createdBy: c.get('person').id }), 201)
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.get('/initiatives/:id', (c) => {
    const initiative = loadInitiative(c.req.param('id'))
    if (!initiative) return c.json({ error: 'initiative_not_found' }, 404)
    const counts = initiativeCounts()
    return c.json({
      initiative: withCounts(initiative, counts),
      streams: listStreams(initiative.id),
      tasks: listTasks({ initiativeId: initiative.id }).map((task) =>
        taskFor(task, readsAs(c.get('person').id)),
      ),
      milestones: listMilestones({ initiativeId: initiative.id }),
    })
  })

  routes.patch('/initiatives/:id', async (c) => {
    const parsed = parse(patchInitiativeSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_initiative', issues: parsed.issues }, 400)
    try {
      return c.json(updateInitiative(c.req.param('id'), parsed.data))
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.post('/initiatives/:id/streams', async (c) => {
    const parsed = parse(streamSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_stream', issues: parsed.issues }, 400)
    try {
      return c.json(addStream(c.req.param('id'), parsed.data), 201)
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.patch('/initiatives/:id/streams/:streamId', async (c) => {
    const parsed = parse(patchStreamSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_stream', issues: parsed.issues }, 400)
    const initiativeId = c.req.param('id')
    if (!listStreams(initiativeId).some((stream) => stream.id === c.req.param('streamId')))
      return c.json({ error: 'stream_not_found' }, 404)
    try {
      return c.json(updateStream(c.req.param('streamId'), parsed.data))
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.post('/initiatives/:id/tasks', async (c) => {
    const parsed = parse(createTaskSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_task', issues: parsed.issues }, 400)
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId))
      return c.json({ error: 'person_not_found' }, 400)
    try {
      const task = createTask({ ...parsed.data, initiativeId: c.req.param('id') }, actor(c.get('person').id))
      return c.json(task, 201)
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.get('/initiatives/:id/tasks/:number', (c) => {
    const initiative = loadInitiative(c.req.param('id'))
    if (!initiative) return c.json({ error: 'initiative_not_found' }, 404)
    const found = loadTask(initiative.id, c.req.param('number'))
    if (!found) return c.json({ error: 'task_not_found' }, 404)
    const reads = readsAs(c.get('person').id)
    const task = taskFor(found, reads)
    return c.json({
      task,
      initiative,
      streams: listStreams(initiative.id),
      events: taskEventsFor(listTaskEvents(task.id), reads),
      requests: task.requestIds.map((id) => requestSummary(id, c.get('person').id)),
    })
  })

  const taskRoute = (
    path: string,
    method: 'post' | 'patch' | 'delete',
    handler: (
      task: InitiativeTask,
      body: unknown,
      personId: string,
      params: Record<string, string>,
    ) => InitiativeTask | TaskEvent | { error: string; issues?: string[] },
  ) => {
    routes[method](`/initiatives/:id/tasks/:number${path}`, async (c) => {
      const task = loadTask(c.req.param('id'), c.req.param('number'))
      if (!task) return c.json({ error: 'task_not_found' }, 404)
      try {
        const result = handler(
          task,
          await readJson(c),
          c.get('person').id,
          c.req.param() as Record<string, string>,
        )
        if ('error' in result) return c.json(result, 400)
        return c.json('requestIds' in result ? taskFor(result, readsAs(c.get('person').id)) : result)
      } catch (error) {
        const { body, status } = failure(error)
        return c.json(body, status)
      }
    })
  }

  taskRoute('', 'patch', (task, body, personId) => {
    const parsed = parse(patchTaskSchema, body)
    if (!parsed.ok) return { error: 'invalid_task', issues: parsed.issues }
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId)) return { error: 'person_not_found' }
    return updateTask(task.id, parsed.data, actor(personId))
  })

  taskRoute('/comments', 'post', (task, body, personId) => {
    const parsed = parse(commentSchema, body)
    if (!parsed.ok) return { error: 'invalid_comment', issues: parsed.issues }
    return commentTask(task.id, parsed.data.text, actor(personId))
  })

  taskRoute('/checklist', 'post', (task, body, personId) => {
    const parsed = parse(checklistAddSchema, body)
    if (!parsed.ok) return { error: 'invalid_item', issues: parsed.issues }
    return addChecklistItem(task.id, parsed.data.text, actor(personId))
  })

  taskRoute('/checklist/:index', 'patch', (task, body, personId, params) => {
    const parsed = parse(checklistSetSchema, body)
    if (!parsed.ok) return { error: 'invalid_item', issues: parsed.issues }
    return setChecklistItem(task.id, Number(params.index), parsed.data.done, actor(personId))
  })

  taskRoute('/checklist/:index', 'delete', (task, _body, _personId, params) =>
    removeChecklistItem(task.id, Number(params.index)),
  )

  taskRoute('/links', 'post', (task, body, personId) => {
    const parsed = parse(link, body)
    if (!parsed.ok) return { error: 'invalid_link', issues: parsed.issues }
    return addTaskLink(task.id, { url: parsed.data.url, title: parsed.data.title ?? '' }, actor(personId))
  })

  taskRoute('/links/:index', 'delete', (task, _body, _personId, params) =>
    removeTaskLink(task.id, Number(params.index)),
  )

  taskRoute('/requests', 'post', (task, body, personId) => {
    const parsed = parse(requestLinkSchema, body)
    if (!parsed.ok) return { error: 'invalid_request', issues: parsed.issues }
    const request = getRequest(parsed.data.requestId.toUpperCase()) ?? getRequest(parsed.data.requestId)
    if (!request || !readsRequest(request, personId)) return { error: 'request_not_found' }
    return linkRequest(task.id, request.id, actor(personId))
  })

  taskRoute('/requests/:requestId', 'delete', (task, _body, personId, params) => {
    const requestId = params.requestId as string
    if (!readsAs(personId)(requestId)) return { error: 'request_not_found' }
    return unlinkRequest(task.id, requestId, actor(personId))
  })

  routes.get('/milestones', (c) => {
    const initiative = c.req.query('initiative')
    return c.json(listMilestones({ initiativeId: initiative || undefined }))
  })

  routes.post('/milestones', async (c) => {
    const parsed = parse(createMilestoneSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_milestone', issues: parsed.issues }, 400)
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId))
      return c.json({ error: 'person_not_found' }, 400)
    try {
      return c.json(createMilestone(parsed.data), 201)
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  routes.patch('/milestones/:id', async (c) => {
    const parsed = parse(patchMilestoneSchema, await readJson(c))
    if (!parsed.ok) return c.json({ error: 'invalid_milestone', issues: parsed.issues }, 400)
    if (!getMilestone(c.req.param('id'))) return c.json({ error: 'milestone_not_found' }, 404)
    if (parsed.data.ownerId && !getPerson(parsed.data.ownerId))
      return c.json({ error: 'person_not_found' }, 400)
    try {
      return c.json(updateMilestone(c.req.param('id'), parsed.data))
    } catch (error) {
      const { body, status } = failure(error)
      return c.json(body, status)
    }
  })

  return routes
}
