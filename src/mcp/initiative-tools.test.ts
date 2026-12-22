import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { issueApiToken } from '../domain/api-tokens.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { getTask, linkRequest, listTaskEvents } from '../domain/initiatives.js'
import { createRequest } from '../domain/requests.js'
import { mcpRoutes } from './routes.js'

let nextId = 1
const service = 'initiative-service-token'
const ana = { 'x-propolis-actor-email': 'ana@example.com' }
const bia = { 'x-propolis-actor-email': 'bia@example.com' }

async function rpc(token: string, method: string, params: Record<string, unknown>, extra = {}) {
  const response = await mcpRoutes({} as never).request('/', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  return (await response.json()) as {
    result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }
    error?: { message: string }
  }
}

async function tool(name: string, args: Record<string, unknown>, extra: Record<string, string> = ana) {
  const body = await rpc(service, 'tools/call', { name, arguments: args }, extra)
  const text = body.result?.content?.[0]?.text ?? body.error?.message ?? ''
  return { isError: Boolean(body.result?.isError || body.error), text, json: () => JSON.parse(text) }
}

describe('initiative tools', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    process.env.MCP_SERVICE_TOKENS = service
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
  })

  afterEach(() => {
    delete process.env.MCP_SERVICE_TOKENS
  })

  it('leave out the requests of a restricted board', async () => {
    createBoard({
      id: 'people',
      name: 'People',
      prefix: 'GEN-',
      settings: { ...defaultSettings(), access: { members: ['slack:U1'] } },
    })
    const secret = createRequest({ boardId: 'people', title: 'Private', requesterId: 'slack:U1' })
    const open = createRequest({ boardId: 'tech', title: 'Open', requesterId: 'slack:U1' })
    await tool('create_initiative', { name: 'Plan', starts_on: '2030-01-07', ends_on: '2030-02-15' })
    await tool('create_task', { initiative: 'plan', title: 'Do it' })
    const task = getTask('plan', 1)
    if (!task) throw new Error('task missing')
    linkRequest(task.id, secret.id, { origin: 'board' })
    linkRequest(task.id, open.id, { origin: 'board' })
    for (const [name, args] of [
      ['get_task', { initiative: 'plan', task: 1 }],
      ['list_tasks', { initiative: 'plan' }],
      ['get_initiative', { initiative: 'plan' }],
      ['comment_task', { initiative: 'plan', task: 1, text: 'hi' }],
    ] as const) {
      const { text } = await tool(name, args)
      expect(text, name).toContain(open.id)
      expect(text, name).not.toContain(secret.id)
    }
  })

  it('are offered to an unscoped token and hidden from a board token', async () => {
    const names = (await rpc(service, 'tools/list', {})).result?.tools?.map((item) => item.name) ?? []
    expect(names).toEqual(
      expect.arrayContaining([
        'list_initiatives',
        'get_initiative',
        'create_initiative',
        'update_initiative',
        'list_tasks',
        'get_task',
        'create_task',
        'update_task',
        'pick_task',
        'comment_task',
        'link_task',
        'check_task',
        'list_milestones',
        'create_milestone',
        'update_milestone',
      ]),
    )
    const scoped = issueApiToken({ name: 'tech-only', boardId: 'tech' }).token
    const scopedNames = (await rpc(scoped, 'tools/list', {})).result?.tools?.map((item) => item.name) ?? []
    expect(scopedNames).not.toContain('list_tasks')
  })

  it('plans an initiative and lets the actor pick, link and finish a task', async () => {
    const created = await tool('create_initiative', {
      name: 'Reader Revamp',
      starts_on: '2030-01-07',
      ends_on: '2030-02-15',
      streams: ['Profile', 'Search'],
    })
    expect(created.json()).toEqual(expect.objectContaining({ initiative: 'reader-revamp' }))

    const task = await tool('create_task', {
      initiative: 'Reader Revamp',
      title: 'Profile page',
      stream: 'profile',
      week: '2030-01-09',
    })
    expect(task.json()).toEqual(
      expect.objectContaining({ task: 'T-1', stream: 'Profile', week: '2030-01-07' }),
    )

    const picked = await tool('pick_task', { initiative: 'reader-revamp', task: 'T-1' })
    expect(picked.json()).toEqual(
      expect.objectContaining({
        status: 'doing',
        owner: expect.objectContaining({ email: 'ana@example.com' }),
      }),
    )
    expect((await tool('pick_task', { initiative: 'reader-revamp', task: 1 }, bia)).isError).toBe(true)

    const request = createRequest({ boardId: 'tech', title: 'Profile is blank', requesterId: 'slack:U1' })
    await tool('link_task', {
      initiative: 'reader-revamp',
      task: 1,
      url: 'https://github.com/acme/app/pull/3',
    })
    await tool('link_task', { initiative: 'reader-revamp', task: 1, request: request.id })
    await tool('check_task', { initiative: 'reader-revamp', task: 1, item: 'Empty state' })
    await tool('comment_task', { initiative: 'reader-revamp', task: 1, text: 'Ready for review' })
    await tool('update_task', { initiative: 'reader-revamp', task: 1, status: 'done' })

    const detail = (await tool('get_task', { initiative: 'reader-revamp', task: 'T-1' })).json()
    expect(detail).toEqual(
      expect.objectContaining({
        status: 'done',
        pullRequest: 'https://github.com/acme/app/pull/3',
        checklist: [{ item: 1, text: 'Empty state', done: true }],
        requests: [expect.objectContaining({ id: request.id, title: 'Profile is blank' })],
      }),
    )
    const stored = getTask('reader-revamp', 1)
    const actors = new Set(listTaskEvents(stored?.id as string).map((event) => event.actorId))
    expect(actors).toEqual(new Set(['email:ana@example.com']))

    const mine = (await tool('list_tasks', { owner: 'me', open: false })).json()
    expect(mine.total).toBe(1)
  })

  it('explains what is wrong with an unknown initiative, stream or person', async () => {
    await tool('create_initiative', { name: 'Alpha', starts_on: '2030-01-07', ends_on: '2030-02-15' })
    const initiative = await tool('get_initiative', { initiative: 'nope' })
    expect(initiative.isError).toBe(true)
    expect(initiative.text).toContain('alpha')
    const stream = await tool('create_task', { initiative: 'alpha', title: 'X', stream: 'Ghost' })
    expect(stream.isError).toBe(true)
    const owner = await tool('create_task', { initiative: 'alpha', title: 'X', owner: 'Nobody Here' })
    expect(owner.isError).toBe(true)
  })

  it('creates a shared milestone and updates its status', async () => {
    await tool('create_initiative', { name: 'Alpha', starts_on: '2030-01-07', ends_on: '2030-02-15' })
    const created = (await tool('create_milestone', { title: 'Demo', due_on: '2030-01-11' })).json()
    await tool('update_milestone', { milestone: created.milestone, status: 'on_track' })
    const listed = (await tool('list_milestones', { initiative: 'alpha' })).json()
    expect(listed.milestones).toEqual([expect.objectContaining({ title: 'Demo', status: 'on_track' })])
  })
})
