import { beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createSession, upsertSlackPerson } from '../domain/people.js'
import { createRequest } from '../domain/requests.js'
import { apiRoutes } from './api.js'

let cookie: string
let me: { id: string }

function call(path: string, init: { method?: string; body?: unknown; signedIn?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (init.signedIn !== false) headers.cookie = `propolis_session=${cookie}`
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  return apiRoutes(loadConfig()).request(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

describe('initiatives api', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    me = upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva' })
    cookie = createSession(me.id)
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
  })

  it('requires a session', async () => {
    expect((await call('/initiatives', { signedIn: false })).status).toBe(401)
  })

  it('creates an initiative, a stream and a task, and reads them back', async () => {
    const created = await call('/initiatives', {
      method: 'POST',
      body: { name: 'Reader Revamp', startsOn: '2030-01-07', endsOn: '2030-02-15' },
    })
    expect(created.status).toBe(201)
    const stream = await json<{ id: string }>(
      await call('/initiatives/reader-revamp/streams', { method: 'POST', body: { name: 'Profile' } }),
    )
    const task = await call('/initiatives/reader-revamp/tasks', {
      method: 'POST',
      body: { title: 'Profile page', streamId: stream.id, ownerId: me.id, week: '2030-01-09' },
    })
    expect(task.status).toBe(201)

    const list = await json<{ id: string; openCount: number }[]>(await call('/initiatives'))
    expect(list).toEqual([expect.objectContaining({ id: 'reader-revamp', openCount: 1 })])

    const detail = await json<{ tasks: { ref: string; week: string; ownerId: string }[] }>(
      await call('/initiatives/reader-revamp'),
    )
    expect(detail.tasks).toEqual([
      expect.objectContaining({ ref: 'T-1', week: '2030-01-07', ownerId: me.id }),
    ])
  })

  it('updates a task, comments on it and links a request', async () => {
    await call('/initiatives', {
      method: 'POST',
      body: { name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' },
    })
    await call('/initiatives/alpha/tasks', { method: 'POST', body: { title: 'Search' } })
    const request = createRequest({ boardId: 'tech', title: 'Search is slow', requesterId: me.id })

    const patched = await call('/initiatives/alpha/tasks/1', {
      method: 'PATCH',
      body: { status: 'blocked', blockedReason: 'Waiting for the index' },
    })
    expect(patched.status).toBe(200)
    expect(
      (await call('/initiatives/alpha/tasks/1', { method: 'PATCH', body: { status: 'nope' } })).status,
    ).toBe(400)
    await call('/initiatives/alpha/tasks/1/comments', {
      method: 'POST',
      body: { text: 'Asked the data team' },
    })
    const linked = await call('/initiatives/alpha/tasks/1/requests', {
      method: 'POST',
      body: { requestId: request.id.toLowerCase() },
    })
    expect(linked.status).toBe(200)
    expect(
      (await call('/initiatives/alpha/tasks/1/requests', { method: 'POST', body: { requestId: 'REQ-999' } }))
        .status,
    ).toBe(400)

    const detail = await json<{
      task: { status: string; requestIds: string[] }
      events: { kind: string; actorId?: string }[]
      requests: { id: string; title: string }[]
    }>(await call('/initiatives/alpha/tasks/T-1'))
    expect(detail.task.status).toBe('blocked')
    expect(detail.requests).toEqual([expect.objectContaining({ id: request.id, title: 'Search is slow' })])
    expect(detail.events.map((event) => event.kind)).toEqual([
      'created',
      'changed',
      'changed',
      'comment',
      'request_linked',
    ])
    expect(detail.events.every((event) => event.actorId === me.id)).toBe(true)
  })

  it('creates and updates a milestone', async () => {
    const created = await json<{ id: string }>(
      await call('/milestones', { method: 'POST', body: { title: 'Demo', dueOn: '2030-01-11' } }),
    )
    const updated = await call(`/milestones/${created.id}`, { method: 'PATCH', body: { status: 'at_risk' } })
    expect(await json<{ status: string }>(updated)).toEqual(expect.objectContaining({ status: 'at_risk' }))
    expect((await call('/milestones/missing', { method: 'PATCH', body: { status: 'done' } })).status).toBe(
      404,
    )
  })

  it('answers 404 for an unknown initiative or task', async () => {
    expect((await call('/initiatives/missing')).status).toBe(404)
    await call('/initiatives', {
      method: 'POST',
      body: { name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' },
    })
    expect((await call('/initiatives/alpha/tasks/9')).status).toBe(404)
    expect((await call('/initiatives/alpha/tasks/9', { method: 'PATCH', body: { title: 'x' } })).status).toBe(
      404,
    )
  })
})
