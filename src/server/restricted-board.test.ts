import { beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { issueApiToken } from '../domain/api-tokens.js'
import { createBoard, defaultSettings, getBoardOrThrow } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createSession, upsertSlackPerson } from '../domain/people.js'
import {
  addInternalNote,
  addMessage,
  createRequest,
  findRequestBySlackThread,
  getRequestOrThrow,
  listRequests,
  recordHandoff,
} from '../domain/requests.js'
import type { BoardIntake, BoardSettings, Request } from '../domain/types.js'
import { intakeAuthorized } from '../intake/routes.js'
import { setSlackDirectory } from '../slack/directory.js'
import { setSlackFileStore } from '../slack/files.js'
import { apiRoutes } from './api.js'

const TEAM = 'slack:U1'
const ASKER = 'slack:U2'
const OTHER = 'slack:U3'
const HELPER = 'slack:U4'

let sessions: Record<string, string>

const settings: BoardSettings = {
  ...defaultSettings(),
  access: { members: [TEAM, HELPER] },
  inputs: { form: true, slackChannelId: 'C0000000009' },
  types: [{ key: 'benefit', label: 'Benefit', color: '#5B7FD6', ownerId: TEAM }],
  fields: [{ key: 'guests', label: 'Guests', kind: 'text' }],
  rotation: [{ personId: TEAM }],
  rules: { operators: [TEAM] },
}

function call(path: string, as: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { cookie: `propolis_session=${sessions[as]}` }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  return apiRoutes(loadConfig()).request(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

async function json<T>(response: Response | Promise<Response>): Promise<T> {
  return (await (await response).json()) as T
}

const ids = (requests: { id: string }[]) => requests.map((request) => request.id)

describe('restricted board', () => {
  let asked: Request
  let foreign: Request

  beforeEach(() => {
    setSlackDirectory(undefined)
    setSlackFileStore(undefined)
    openTestDatabase()
    clearRequestEventListeners()
    sessions = {}
    for (const [slackUserId, name] of [
      ['U1', 'Ana Team'],
      ['U2', 'Bruno Asker'],
      ['U3', 'Carla Other'],
      ['U4', 'Davi Helper'],
    ] as const) {
      const person = upsertSlackPerson({ slackUserId, name })
      sessions[person.id] = createSession(person.id)
    }
    createBoard({ id: 'people', name: 'People', prefix: 'GEN-', description: 'What to ask here', settings })
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
    asked = createRequest({ boardId: 'people', title: 'Mine', requesterId: ASKER, ownerId: TEAM })
    foreign = createRequest({ boardId: 'people', title: 'Private', requesterId: TEAM, ownerId: TEAM })
  })

  it('shows every request to a member', async () => {
    expect(ids(await json(call('/requests?board=people', TEAM))).sort()).toEqual([asked.id, foreign.id])
    const { boards } = await json<{ boards: { id: string; canManage: boolean; openCount: number }[] }>(
      call('/boards', TEAM),
    )
    expect(boards.find((board) => board.id === 'people')).toMatchObject({
      restricted: true,
      canManage: true,
      openCount: 2,
    })
    expect((await call(`/requests/${asked.id}`, TEAM)).status).toBe(200)
  })

  it('shows only their own requests to anyone else, in every list', async () => {
    for (const path of ['/requests?board=people', '/requests', '/requests?q=i', '/requests?owner=slack:U1']) {
      expect(ids(await json(call(path, ASKER)))).toEqual([asked.id])
      expect(ids(await json(call(path, OTHER)))).toEqual([])
    }
    const counts = async (as: string) =>
      (await json<{ boards: { id: string; openCount: number }[] }>(call('/boards', as))).boards.find(
        (board) => board.id === 'people',
      )?.openCount
    expect(await counts(ASKER)).toBe(1)
    expect(await counts(OTHER)).toBe(0)
  })

  it('answers not found for a request of someone else', async () => {
    expect((await call(`/requests/${foreign.id}`, ASKER)).status).toBe(404)
    expect((await call(`/requests/${foreign.id}/attachments/0`, ASKER)).status).toBe(404)
    for (const [path, method, body] of [
      ['/messages', 'POST', { text: 'hi' }],
      ['/stage', 'POST', { stage: 'done' }],
      ['/owner', 'POST', { ownerId: null }],
      ['', 'PATCH', { title: 'changed' }],
      ['/move', 'POST', { boardId: 'tech' }],
    ] as const) {
      expect((await call(`/requests/${foreign.id}${path}`, ASKER, { method, body })).status).toBe(404)
    }
    expect(getRequestOrThrow(foreign.id)).toMatchObject({ title: 'Private', stage: 'new', ownerId: TEAM })
  })

  it('hides who can see the board and how it works from a requester', async () => {
    const board = await json<Record<string, unknown>>(call('/boards/people', ASKER))
    expect(board).toMatchObject({ name: 'People', restricted: true, canManage: false })
    expect(board.settings).toEqual({
      inputs: { form: true },
      types: [{ key: 'benefit', label: 'Benefit', color: '#5B7FD6' }],
      fields: [{ key: 'guests', label: 'Guests', kind: 'text' }],
      rotation: [],
      rules: {},
    })
  })

  it('lets a requester open, read and answer a request, without the team notes', async () => {
    const created = await call('/requests', OTHER, {
      method: 'POST',
      body: { boardId: 'people', title: 'Access for my family', type: 'benefit' },
    })
    expect(created.status).toBe(201)
    const request = await json<Request>(created)
    addInternalNote(request.id, 'check the budget', TEAM)
    recordHandoff({ requestId: request.id, title: 'Handoff', diagnosis: 'secret diagnosis' })
    addMessage({
      requestId: request.id,
      text: 'Who will use it?',
      voice: 'team',
      actorId: TEAM,
      origin: 'board',
    })
    expect(
      (
        await call(`/requests/${request.id}/messages`, OTHER, {
          method: 'POST',
          body: { text: 'Two people' },
        })
      ).status,
    ).toBe(201)

    const detail = await json<{
      canManage: boolean
      activities: { kind: string; data: { text?: string } }[]
    }>(call(`/requests/${request.id}`, OTHER))
    expect(detail.canManage).toBe(false)
    expect(detail.activities.map((activity) => activity.kind)).toEqual(['created', 'message', 'message'])
    expect(JSON.stringify(detail)).not.toContain('budget')
    expect(JSON.stringify(detail)).not.toContain('secret diagnosis')
  })

  it('keeps the controls of the team away from the requester', async () => {
    for (const [path, method, body] of [
      ['/messages', 'POST', { text: 'note', internal: true }],
      ['/stage', 'POST', { stage: 'done' }],
      ['/owner', 'POST', { ownerId: ASKER }],
      ['', 'PATCH', { title: 'changed' }],
      ['/move', 'POST', { boardId: 'tech' }],
    ] as const) {
      expect((await call(`/requests/${asked.id}${path}`, ASKER, { method, body })).status).toBe(403)
    }
    expect(getRequestOrThrow(asked.id)).toMatchObject({ title: 'Mine', stage: 'new', ownerId: TEAM })
    expect(listRequests({ boardId: 'tech' })).toEqual([])
  })

  it('lets only a member change the board, its members and its tokens', async () => {
    const { record } = issueApiToken({ name: 'board token', boardId: 'people' })
    const put = (as: string, next: unknown) =>
      call('/boards/people/settings', as, { method: 'PUT', body: next })
    expect((await put(ASKER, { ...settings, access: { members: [ASKER, TEAM] } })).status).toBe(403)
    expect((await call('/boards/people', ASKER, { method: 'PATCH', body: { name: 'x' } })).status).toBe(403)
    expect((await call('/boards/people/agent/test', ASKER, { method: 'POST' })).status).toBe(403)
    expect(
      (await call('/tokens', ASKER, { method: 'POST', body: { name: 'mine', boardId: 'people' } })).status,
    ).toBe(403)
    expect(await json(call('/tokens', ASKER))).toEqual([])
    expect((await call(`/tokens/${record.id}`, ASKER, { method: 'DELETE' })).status).toBe(404)
    expect(await json<unknown[]>(call('/tokens', TEAM))).toHaveLength(1)

    expect((await put(TEAM, { ...settings, access: { members: [TEAM, OTHER] } })).status).toBe(200)
    expect(getBoardOrThrow('people').settings.access).toEqual({ members: [TEAM, OTHER] })
    expect((await call(`/requests/${foreign.id}`, OTHER)).status).toBe(200)
  })

  it('refuses settings that open the board, lock the editor out or name someone from outside', async () => {
    const issuesOf = async (next: unknown) => {
      const response = await call('/boards/people/settings', TEAM, { method: 'PUT', body: next })
      expect(response.status).toBe(400)
      return (await json<{ issues: string[] }>(response)).issues.join('\n')
    }
    const { access: _access, ...opened } = settings
    expect(await issuesOf(opened)).toContain('cannot be opened')
    const free = { ...settings, types: [], rotation: [], rules: {} }
    expect(await issuesOf({ ...free, access: { members: [HELPER] } })).toContain('you cannot remove yourself')
    expect(await issuesOf({ ...free, access: { members: [TEAM, 'slack:U99'] } })).toContain('unknown person')
    expect(await issuesOf({ ...settings, rotation: [{ personId: OTHER }] })).toContain('not a member')
    expect(await issuesOf({ ...settings, access: { members: [] } })).toContain('access.members')
    createRequest({ boardId: 'people', title: 'Held', requesterId: ASKER, ownerId: HELPER })
    expect(await issuesOf({ ...settings, access: { members: [TEAM] } })).toContain('still owns open requests')
  })

  it('never restricts a board that is open to everyone', async () => {
    const response = await call('/boards/tech/settings', TEAM, {
      method: 'PUT',
      body: { ...defaultSettings(), access: { members: [TEAM] } },
    })
    expect(response.status).toBe(400)
    expect(getBoardOrThrow('tech').settings.access).toBeUndefined()
  })

  it('accepts only a member as owner and only a member moves a request in', async () => {
    const owner = (ownerId: string) =>
      call(`/requests/${asked.id}/owner`, TEAM, { method: 'POST', body: { ownerId } })
    expect((await owner(OTHER)).status).toBe(400)
    expect((await owner(HELPER)).status).toBe(200)
    const open = createRequest({ boardId: 'tech', title: 'Open', requesterId: ASKER })
    const move = (as: string) =>
      call(`/requests/${open.id}/move`, as, { method: 'POST', body: { boardId: 'people' } })
    expect((await move(OTHER)).status).toBe(403)
    expect((await move(TEAM)).status).toBe(200)
  })

  it('does not show the origin of a request that left the board', async () => {
    const moved = await json<Request>(
      call(`/requests/${foreign.id}/move`, TEAM, { method: 'POST', body: { boardId: 'tech' } }),
    )
    const detail = await json<{ movedFrom?: unknown }>(call(`/requests/${moved.id}`, OTHER))
    expect(detail.movedFrom).toBeUndefined()
  })

  it('does not give a former member the requests they still own', async () => {
    createRequest({ boardId: 'people', title: 'Left behind', requesterId: ASKER, ownerId: OTHER })
    const mine = await json<Record<string, unknown[]>>(call('/mine', OTHER))
    expect(Object.values(mine).flat()).toEqual([])
    const asking = await json<{ asked: { request: { id: string } }[] }>(call('/mine', ASKER))
    expect(asking.asked.map((item) => item.request.id)).toContain(asked.id)
  })

  it('hides a linked request on an initiative task and refuses to link one', async () => {
    await call('/initiatives', TEAM, {
      method: 'POST',
      body: { name: 'Plan', startsOn: '2030-01-07', endsOn: '2030-02-15' },
    })
    await call('/initiatives/plan/tasks', TEAM, { method: 'POST', body: { title: 'Do it' } })
    const link = (as: string) =>
      call('/initiatives/plan/tasks/1/requests', as, { method: 'POST', body: { requestId: foreign.id } })
    expect((await link(OTHER)).status).toBe(400)
    expect((await link(TEAM)).status).toBe(200)
    const task = (as: string) => json<{ requests: unknown[] }>(call('/initiatives/plan/tasks/1', as))
    expect((await task(OTHER)).requests).toEqual([])
    expect((await task(TEAM)).requests).toEqual([expect.objectContaining({ title: 'Private' })])
    for (const [path, method, body] of [
      ['/initiatives/plan', 'GET', undefined],
      ['/initiatives/plan/tasks/1', 'GET', undefined],
      ['/initiatives/plan/tasks/1', 'PATCH', { title: 'Do it now' }],
    ] as const) {
      expect(await (await call(path, OTHER, { method, body })).text()).not.toContain(foreign.id)
      expect(await (await call(path, TEAM, { method, body })).text()).toContain(foreign.id)
    }
    const comment = await call('/initiatives/plan/tasks/1/comments', OTHER, {
      method: 'POST',
      body: { text: 'hi' },
    })
    expect(await json(comment)).toMatchObject({ kind: 'comment', data: { text: 'hi' } })
    const unlink = (as: string) =>
      call(`/initiatives/plan/tasks/1/requests/${foreign.id}`, as, { method: 'DELETE' })
    expect((await unlink(OTHER)).status).toBe(400)
    expect((await unlink(TEAM)).status).toBe(200)
  })

  it('keeps the thread of the team out of what a requester receives', async () => {
    const request = createRequest({
      boardId: 'people',
      title: 'From the channel',
      requesterId: ASKER,
      slack: { channel: 'C0000000009', threadTs: '1.1', source: 'channel' },
    })
    for (const path of [`/requests/${request.id}`, '/requests', '/mine']) {
      expect(await (await call(path, ASKER)).text()).toContain(request.id)
      expect(await (await call(path, ASKER)).text()).not.toContain('C0000000009')
    }
    expect(await (await call(`/requests/${request.id}`, TEAM)).text()).toContain('C0000000009')
  })

  it('cuts the thread of a request that enters or leaves the board', async () => {
    const thread = (channel: string) => ({ channel, threadTs: '1.1', source: 'channel' as const })
    const move = async (id: string, boardId: string) =>
      json<Request>(call(`/requests/${id}/move`, TEAM, { method: 'POST', body: { boardId } }))
    const open = createRequest({
      boardId: 'tech',
      title: 'Asked in the open',
      requesterId: ASKER,
      slack: thread('C0000000001'),
    })
    const entered = await move(open.id, 'people')
    expect(entered).toMatchObject({ boardId: 'people', title: 'Asked in the open' })
    expect(getRequestOrThrow(entered.id).slack).toBeUndefined()
    expect(findRequestBySlackThread('C0000000001', '1.1')).toBeUndefined()

    const kept = createRequest({
      boardId: 'people',
      title: 'Not for us',
      requesterId: ASKER,
      slack: thread('C0000000009'),
    })
    const left = await move(kept.id, 'tech')
    expect(getRequestOrThrow(left.id).slack).toBeUndefined()

    createBoard({ id: 'ops', name: 'Ops', prefix: 'OPS-' })
    const between = createRequest({
      boardId: 'tech',
      title: 'Between open boards',
      requesterId: ASKER,
      slack: thread('C0000000002'),
    })
    expect(getRequestOrThrow((await move(between.id, 'ops')).id).slack).toEqual(thread('C0000000002'))
  })

  it('takes only a private channel, and hides its name from everyone else', async () => {
    const channel = (id: string, isPrivate: boolean) => ({
      id,
      name: id.toLowerCase(),
      isPrivate,
      isMember: true,
    })
    const put = (slackChannelId: string) =>
      call('/boards/people/settings', TEAM, {
        method: 'PUT',
        body: { ...settings, inputs: { form: true, slackChannelId } },
      })
    expect((await put('C0000000008')).status).toBe(400)
    setSlackDirectory({
      channels: async () => [
        channel('C0000000007', false),
        channel('C0000000008', true),
        channel('C0000000009', true),
      ],
      members: async () => [],
      knownMembers: () => [],
      resolve: async () => [],
      sweep: async () => 0,
    })
    const names = async (as: string) =>
      (await json<{ channels: { id: string }[] }>(call('/slack/channels', as))).channels.map(({ id }) => id)
    expect(await names(ASKER)).toEqual(['C0000000007', 'C0000000008'])
    expect(await names(TEAM)).toHaveLength(3)
    expect((await put('C0000000007')).status).toBe(400)
    expect((await put('C0000000099')).status).toBe(400)
    expect((await put('C0000000009')).status).toBe(200)
    expect((await put('C0000000008')).status).toBe(200)
  })

  it('looks up records only for a member', async () => {
    expect((await call('/boards/people/fields/guests/records?q=ana', ASKER)).status).toBe(403)
    expect((await call('/boards/people/fields/guests/records?q=ana', TEAM)).status).toBe(404)
  })

  it('takes an intake only with its own secret or a token of the board', () => {
    const board = getBoardOrThrow('people')
    const intake = { key: 'form', name: 'Form', fields: [] } as unknown as BoardIntake
    const allowed = (boardId?: string, target = board) =>
      intakeAuthorized(target, intake, `Bearer ${issueApiToken({ name: 'agent', boardId }).token}`)
    expect(allowed()).toBe(false)
    expect(allowed('tech')).toBe(false)
    expect(allowed('people')).toBe(true)
    expect(allowed(undefined, getBoardOrThrow('tech'))).toBe(true)
  })
})
