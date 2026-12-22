import { beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createSession, upsertSlackPerson } from '../domain/people.js'
import { createRequest, getRequest, listActivities } from '../domain/requests.js'
import type { BoardSettings } from '../domain/types.js'
import { createDirectory, setSlackDirectory } from '../slack/directory.js'
import { type SlackFileStore, setSlackFileStore } from '../slack/files.js'
import type { SlackApi } from '../slack/api.js'
import { apiRoutes } from './api.js'

const settings: BoardSettings = {
  ...defaultSettings(),
  fields: [
    {
      key: 'product',
      label: 'Product',
      kind: 'select',
      required: true,
      groupable: true,
      options: [
        { value: 'web', label: 'Web' },
        { value: 'mobile', label: 'Mobile' },
      ],
    },
    { key: 'customer', label: 'Customer', kind: 'text' },
  ],
  defaultGroupBy: 'product',
}

let cookie: string
let otherCookie: string
let me: { id: string }
let other: { id: string }
const api = () => apiRoutes(loadConfig())

function call(path: string, init: { method?: string; body?: unknown; as?: string } = {}) {
  const headers: Record<string, string> = {}
  const session = init.as ?? cookie
  if (session) headers.cookie = `propolis_session=${session}`
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  return api().request(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

describe('api', () => {
  beforeEach(() => {
    setSlackDirectory(undefined)
    setSlackFileStore(undefined)
    openTestDatabase()
    clearRequestEventListeners()
    me = upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva', slackUserToken: 'xoxp-secret' })
    other = upsertSlackPerson({ slackUserId: 'U2', name: 'Bruno Costa' })
    cookie = createSession(me.id)
    otherCookie = createSession(other.id)
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-', settings })
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-' })
  })

  it('searches records only for a signed-in person and only on a record field', async () => {
    expect((await call('/boards/tech/fields/customer/records?q=example', { as: '' })).status).toBe(401)
    expect((await call('/boards/tech/fields/customer/records?q=example')).status).toBe(404)
    expect((await call('/boards/nope/fields/customer/records?q=example')).status).toBe(404)
  })

  it('splits my requests by whose turn it is and counts only mine', async () => {
    const owned = createRequest({ boardId: 'tech', title: 'Owned', requesterId: other.id, ownerId: me.id })
    const asked = createRequest({ boardId: 'tech', title: 'Asked', requesterId: me.id, ownerId: other.id })
    const mine = (await (await call('/mine')).json()) as Record<string, { request: { id: string } }[]>
    expect(mine.yours?.map((item) => item.request.id)).toEqual([owned.id])
    expect(mine.asked?.map((item) => item.request.id)).toEqual([asked.id])
    expect(mine.waiting).toEqual([])
    expect(mine.agent).toEqual([])
    const boards = (await (await call('/boards')).json()) as { mine: number }
    expect(boards.mine).toBe(1)
  })

  it('rejects anonymous calls but exposes the config', async () => {
    expect((await call('/boards', { as: '' })).status).toBe(401)
    const config = await call('/config', { as: '' })
    expect(config.status).toBe(200)
    expect(await config.json()).toMatchObject({ locale: 'en' })
  })

  it('lists boards with counts and hides slack tokens', async () => {
    createRequest({ boardId: 'tech', title: 'A', requesterId: me.id, fields: { product: 'web' } })
    const boards = (await (await call('/boards')).json()) as {
      boards: { id: string; openCount: number }[]
      mine: number
    }
    expect(boards.boards.find((board) => board.id === 'tech')?.openCount).toBe(1)
    expect(boards.mine).toBe(0)
    const people = JSON.stringify(await (await call('/people')).json())
    expect(people).toContain('Ana Silva')
    expect(people).not.toContain('xoxp-secret')
    const profile = (await (await call('/me')).json()) as { slackConnected: boolean }
    expect(profile.slackConnected).toBe(true)
  })

  it('returns 404 for unknown boards and requests', async () => {
    expect((await call('/boards/nope')).status).toBe(404)
    expect((await call('/requests/NOPE-1')).status).toBe(404)
    expect((await call('/nothing')).status).toBe(404)
    expect((await call('/requests/NOPE-1/stage', { method: 'POST', body: { stage: 'doing' } })).status).toBe(
      404,
    )
  })

  it('validates and saves board settings', async () => {
    const bad = await call('/boards/tech/settings', {
      method: 'PUT',
      body: { ...settings, defaultGroupBy: 'customer' },
    })
    expect(bad.status).toBe(400)
    const badAgent = await call('/boards/tech/settings', {
      method: 'PUT',
      body: { ...settings, agent: { enabled: true, name: 'Bot', endpoint: 'not a url' } },
    })
    expect(badAgent.status).toBe(400)
    const agent = { enabled: true, name: 'Bot', endpoint: 'https://agents.example.com/messages' }
    const refused = [
      { ...settings, agent: { ...agent, tokenEnv: 'SESSION_SECRET' } },
      { ...settings, agent: { ...agent, secretEnv: 'GOOGLE_CLIENT_SECRET' } },
      { ...settings, agent: { ...agent, tokenEnv: 'PROPOLIS_SLACK_TECH_BOT_TOKEN' } },
      { ...settings, agent: { ...agent, endpoint: 'http://169.254.169.254/latest/meta-data' } },
      { ...settings, agent: { ...agent, enabled: false, endpoint: 'http://10.0.0.1/hook' } },
      { ...settings, intakes: [{ key: 'crm', name: 'CRM', title: 'title', tokenEnv: 'MCP_SERVICE_TOKENS' }] },
      { ...settings, inputs: { ...settings.inputs, slackApp: { botTokenEnv: 'SLACK_BOT_TOKEN' } } },
    ]
    for (const body of refused) {
      expect(
        (await call('/boards/tech/settings', { method: 'PUT', body })).status,
        JSON.stringify(body),
      ).toBe(400)
    }
    const good = await call('/boards/tech/settings', {
      method: 'PUT',
      body: {
        ...settings,
        agent: {
          enabled: true,
          name: 'Bot',
          endpoint: 'https://agents.example.com/messages',
          tokenEnv: 'PROPOLIS_AGENT_TOKEN',
          secretEnv: 'PROPOLIS_AGENT_SECRET',
        },
        inputs: {
          ...settings.inputs,
          slackApp: {
            botTokenEnv: 'PROPOLIS_SLACK_TECH_BOT_TOKEN',
            relaySecretEnv: 'PROPOLIS_SLACK_TECH_RELAY',
          },
        },
        intakes: [{ key: 'crm', name: 'CRM', title: 'title', tokenEnv: 'PROPOLIS_INTAKE_CRM_TOKEN' }],
        rotation: [{ personId: me.id }],
      },
    })
    expect(good.status).toBe(200)
    const board = (await (await call('/boards/tech')).json()) as { settings: BoardSettings }
    expect(board.settings.agent?.name).toBe('Bot')
    expect(board.settings.rotation).toHaveLength(1)
    const unknownPerson = await call('/boards/tech/settings', {
      method: 'PUT',
      body: { ...settings, rotation: [{ personId: 'ghost' }] },
    })
    expect(unknownPerson.status).toBe(400)
    expect((await call('/boards/nope/settings', { method: 'PUT', body: settings })).status).toBe(404)
  })

  it('keeps the writes, quiet people and reply rules of a board, and refuses a write target outside the list', async () => {
    const writes = {
      enabled: true,
      name: 'OMS',
      baseUrl: 'http://backend.test:3001',
      pathPrefix: '/api/admin/orders/',
      keyEnv: 'PROPOLIS_WRITES_OMS_KEY',
      keyHeader: 'x-service-key',
      actorEmailHeader: 'x-actor-email',
      forbidden: [{ method: 'DELETE', path: '/api/admin/orders/orders/:id', reason: 'cancel it' }],
    }
    const agent = {
      enabled: true,
      name: 'Bot',
      endpoint: 'https://agents.example.com/messages',
      quietPeople: ['slack:U9'],
      replyRules: { linkOrigins: ['https://app.example.com'], blockedPhrases: ['troquei'] },
    }
    expect(
      (await call('/boards/tech/settings', { method: 'PUT', body: { ...settings, writes } })).status,
    ).toBe(400)
    process.env.WRITES_ALLOWED_HOSTS = 'backend.test'
    try {
      const refused = [
        { ...writes, keyEnv: 'SESSION_SECRET' },
        { ...writes, keyHeader: 'authorization' },
        { ...writes, baseUrl: 'https://evil.example.com' },
        { ...writes, pathPrefix: 'api-admin' },
      ]
      for (const body of refused) {
        expect(
          (await call('/boards/tech/settings', { method: 'PUT', body: { ...settings, writes: body } }))
            .status,
          JSON.stringify(body),
        ).toBe(400)
      }
      expect(
        (
          await call('/boards/tech/settings', {
            method: 'PUT',
            body: {
              ...settings,
              agent: { ...agent, replyRules: { linkOrigins: ['https://app.example.com/x'] } },
            },
          })
        ).status,
      ).toBe(400)
      const saved = await call('/boards/tech/settings', {
        method: 'PUT',
        body: { ...settings, writes, agent },
      })
      expect(saved.status).toBe(200)
      const board = (await (await call('/boards/tech')).json()) as { settings: BoardSettings }
      expect(board.settings.writes).toEqual(writes)
      expect(board.settings.agent).toMatchObject({ quietPeople: ['slack:U9'], replyRules: agent.replyRules })
    } finally {
      delete process.env.WRITES_ALLOWED_HOSTS
    }
  })

  it('refuses to test an agent endpoint on a private address', async () => {
    updateBoard('tech', {
      settings: {
        ...settings,
        agent: {
          enabled: true,
          name: 'Bot',
          endpoint: 'http://127.0.0.1:9/hook',
          tokenEnv: 'PROPOLIS_AGENT_TOKEN',
        },
      },
    })
    const response = await call('/boards/tech/agent/test', { method: 'POST' })
    expect(await response.json()).toMatchObject({
      ok: false,
      status: 0,
      error: expect.stringMatching(/private address/),
    })
  })

  it('creates requests from the form with the current person as requester', async () => {
    const missing = await call('/requests', { method: 'POST', body: { boardId: 'tech', title: 'Broken' } })
    expect(missing.status).toBe(400)
    const created = await call('/requests', {
      method: 'POST',
      body: { boardId: 'tech', title: 'Broken', type: 'bug', fields: { product: 'web' } },
    })
    expect(created.status).toBe(201)
    const request = (await created.json()) as { id: string; requesterId: string }
    expect(request.id).toBe('REQ-1')
    expect(request.requesterId).toBe(me.id)
    expect(listActivities('REQ-1')[0]?.origin).toBe('board')
    const unknownBoard = await call('/requests', { method: 'POST', body: { boardId: 'x', title: 'a' } })
    expect(unknownBoard.status).toBe(404)
    const badOption = await call('/requests', {
      method: 'POST',
      body: { boardId: 'tech', title: 'a', fields: { product: 'desktop' } },
    })
    expect(badOption.status).toBe(400)
  })

  it('stores form images privately in Slack and serves them only to signed-in people', async () => {
    const stored: { boardId: string; names: string[] }[] = []
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
    const store: SlackFileStore = {
      async upload(boardId, files) {
        stored.push({ boardId, names: files.map((file) => file.name) })
        return files.map((file, index) => ({
          name: file.name,
          url: `https://files.slack.com/files-pri/T1-F${index}/${file.name}`,
          mimetype: 'image/png',
          size: file.data.byteLength,
        }))
      },
      async download(_boardId, url) {
        return url.endsWith('.png') ? png : undefined
      },
    }
    const form = () => {
      const data = new FormData()
      data.set(
        'request',
        JSON.stringify({ boardId: 'tech', title: 'Broken chart', fields: { product: 'web' } }),
      )
      data.append('images', new File([png], 'chart.png', { type: 'image/png' }))
      return data
    }
    const send = (body: FormData, as = cookie) =>
      api().request('/requests', { method: 'POST', headers: { cookie: `propolis_session=${as}` }, body })

    expect((await send(form())).status).toBe(400)

    setSlackFileStore(store)
    expect(await (await call('/config', { as: '' })).json()).toMatchObject({ imageUploads: true })
    const created = await send(form())
    expect(created.status).toBe(201)
    const request = (await created.json()) as { id: string }
    expect(stored).toEqual([{ boardId: 'tech', names: ['chart.png'] }])
    expect(getRequest(request.id)?.attachments?.[0]).toMatchObject({
      name: 'chart.png',
      url: 'https://files.slack.com/files-pri/T1-F0/chart.png',
    })

    const image = await call(`/requests/${request.id}/attachments/0`)
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(image.headers.get('cache-control')).toContain('private')
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png)
    expect((await call(`/requests/${request.id}/attachments/0`, { as: '' })).status).toBe(401)
    expect((await call(`/requests/${request.id}/attachments/5`)).status).toBe(404)

    const svg = form()
    svg.set('images', new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }))
    expect((await send(svg)).status).toBe(400)
    const many = form()
    for (let index = 0; index < 5; index++)
      many.append('images', new File([png], `p${index}.png`, { type: 'image/png' }))
    expect((await send(many)).status).toBe(400)
  })

  it('filters requests', async () => {
    createRequest({ boardId: 'tech', title: 'Login fails', requesterId: me.id, fields: { product: 'web' } })
    createRequest({ boardId: 'tech', title: 'Report empty', requesterId: other.id, ownerId: me.id })
    createRequest({ boardId: 'it', title: 'Laptop', requesterId: other.id })
    const ids = async (query: string) =>
      ((await (await call(`/requests${query}`)).json()) as { id: string }[])
        .map((request) => request.id)
        .sort()
    expect(await ids('?board=tech')).toEqual(['REQ-1', 'REQ-2'])
    expect(await ids('?owner=me')).toEqual(['REQ-2'])
    expect(await ids('?requester=me')).toEqual(['REQ-1'])
    expect(await ids('?q=login')).toEqual(['REQ-1'])
    expect(await ids('?q=it-1')).toEqual(['IT-1'])
    expect(await ids('?stage=new&open=true')).toHaveLength(3)
    expect((await call('/requests?stage=bogus')).status).toBe(400)
  })

  it('returns a request with activities and board', async () => {
    createRequest({ boardId: 'tech', title: 'Login fails', requesterId: me.id })
    const body = (await (await call('/requests/REQ-1')).json()) as {
      request: { id: string }
      activities: { kind: string }[]
      board: { id: string }
    }
    expect(body.request.id).toBe('REQ-1')
    expect(body.board.id).toBe('tech')
    expect(body.activities[0]?.kind).toBe('created')
  })

  it('writes messages and internal notes with the right voice', async () => {
    createRequest({ boardId: 'tech', title: 'Login fails', requesterId: me.id })
    await call('/requests/REQ-1/messages', { method: 'POST', body: { text: 'Still happens' } })
    expect(getRequest('REQ-1')?.lastVoice).toBe('requester')
    await call('/requests/REQ-1/messages', { method: 'POST', body: { text: 'Looking' }, as: otherCookie })
    expect(getRequest('REQ-1')?.lastVoice).toBe('team')
    await call('/requests/REQ-1/messages', {
      method: 'POST',
      body: { text: 'Secret', internal: true },
      as: otherCookie,
    })
    const kinds = listActivities('REQ-1').map((activity) => activity.kind)
    expect(kinds).toEqual(['created', 'message', 'message', 'internal_note'])
    expect(getRequest('REQ-1')?.lastVoice).toBe('team')
    expect((await call('/requests/REQ-1/messages', { method: 'POST', body: { text: '  ' } })).status).toBe(
      400,
    )
  })

  it('changes stage, owner and details', async () => {
    createRequest({ boardId: 'tech', title: 'Login fails', requesterId: me.id })
    const stage = await call('/requests/REQ-1/stage', {
      method: 'POST',
      body: { stage: 'done', resolution: 'duplicate' },
    })
    expect(((await stage.json()) as { resolution: string }).resolution).toBe('duplicate')
    expect((await call('/requests/REQ-1/stage', { method: 'POST', body: { stage: 'later' } })).status).toBe(
      400,
    )
    await call('/requests/REQ-1/owner', { method: 'POST', body: { ownerId: other.id } })
    expect(getRequest('REQ-1')?.ownerId).toBe(other.id)
    expect((await call('/requests/REQ-1/owner', { method: 'POST', body: { ownerId: 'ghost' } })).status).toBe(
      400,
    )
    await call('/requests/REQ-1/owner', { method: 'POST', body: { ownerId: null } })
    expect(getRequest('REQ-1')?.ownerId).toBeUndefined()
    const patched = await call('/requests/REQ-1', {
      method: 'PATCH',
      body: { title: 'Login broken', priority: 'high', type: 'bug', fields: { product: 'mobile' } },
    })
    expect(patched.status).toBe(200)
    expect(getRequest('REQ-1')).toMatchObject({
      title: 'Login broken',
      priority: 'high',
      fields: { product: 'mobile' },
    })
    expect((await call('/requests/REQ-1', { method: 'PATCH', body: { type: 'nope' } })).status).toBe(400)
  })

  it('moves a request to another board', async () => {
    createRequest({ boardId: 'tech', title: 'Laptop', requesterId: me.id })
    expect((await call('/requests/REQ-1/move', { method: 'POST', body: { boardId: 'tech' } })).status).toBe(
      400,
    )
    expect((await call('/requests/REQ-1/move', { method: 'POST', body: { boardId: 'nope' } })).status).toBe(
      404,
    )
    const moved = await call('/requests/REQ-1/move', {
      method: 'POST',
      body: { boardId: 'it', reason: 'hardware' },
    })
    expect((await moved.json()) as { id: string; movedFrom: string }).toMatchObject({
      id: 'IT-1',
      movedFrom: 'REQ-1',
    })
    const detail = (await (await call('/requests/IT-1')).json()) as { movedFrom?: { id: string } }
    expect(detail.movedFrom?.id).toBe('REQ-1')
  })

  it('issues, lists and revokes tokens', async () => {
    const created = await call('/tokens', {
      method: 'POST',
      body: { name: 'Support agent', boardId: 'tech' },
    })
    expect(created.status).toBe(201)
    const { token, record } = (await created.json()) as { token: string; record: { id: string } }
    expect(token.startsWith('ppt_')).toBe(true)
    const listed = JSON.stringify(await (await call('/tokens')).json())
    expect(listed).not.toContain(token)
    expect((await call('/tokens', { method: 'POST', body: { name: '' } })).status).toBe(400)
    expect((await call(`/tokens/${record.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await call(`/tokens/${record.id}`, { method: 'DELETE' })).status).toBe(404)
  })

  it('lists Slack channels and members only when Slack is connected', async () => {
    const off = (await (await call('/slack/channels')).json()) as { available: boolean; reason: string }
    expect(off).toMatchObject({ available: false, reason: 'slack_disabled' })
    const slack: SlackApi = {
      postMessage: async () => undefined,
      openDirectMessage: async () => undefined,
      fetchProfile: async (id) => ({ name: `Person ${id}`, email: `${id}@example.com` }),
      listChannels: async () => [{ id: 'C0000000001', name: 'ask-tech', isPrivate: false, isMember: true }],
      listMembers: async () => [{ slackUserId: 'U9', name: 'Rui Batista', email: 'rui@example.com' }],
    }
    setSlackDirectory(createDirectory(slack))
    const channels = (await (await call('/slack/channels')).json()) as { channels: { name: string }[] }
    expect(channels.channels.map((channel) => channel.name)).toEqual(['ask-tech'])
    const members = JSON.stringify(await (await call('/slack/members')).json())
    expect(members).toContain('Rui Batista')
    expect(members).not.toContain('rui@example.com')
    expect((await call('/slack/channels', { as: '' })).status).toBe(401)
  })

  it('reports a missing Slack scope instead of failing', async () => {
    setSlackDirectory(
      createDirectory({
        postMessage: async () => undefined,
        openDirectMessage: async () => undefined,
        fetchProfile: async () => undefined,
        listChannels: async () => {
          throw Object.assign(new Error('missing_scope'), { data: { error: 'missing_scope' } })
        },
      }),
    )
    const body = (await (await call('/slack/channels')).json()) as { available: boolean; reason: string }
    expect(body).toMatchObject({ available: false, reason: 'missing_scope' })
  })

  it('resolves people so a rotation can use someone the board has not seen yet', async () => {
    setSlackDirectory(
      createDirectory({
        postMessage: async () => undefined,
        openDirectMessage: async () => undefined,
        fetchProfile: async (id) => ({
          name: `Person ${id}`,
          avatarUrl: `https://img.example.com/${id}.png`,
        }),
      }),
    )
    const resolved = (await (
      await call('/people/resolve', { method: 'POST', body: { ids: ['slack:U0000000077'] } })
    ).json()) as { id: string; name: string; avatarUrl: string }[]
    expect(resolved).toEqual([
      expect.objectContaining({ id: 'slack:U0000000077', name: 'Person U0000000077' }),
    ])
    const board = (await (await call('/boards/tech')).json()) as { settings: BoardSettings }
    const saved = await call('/boards/tech/settings', {
      method: 'PUT',
      body: { ...board.settings, rotation: [{ personId: 'slack:U0000000077' }] },
    })
    expect(saved.status).toBe(200)
    expect((await call('/people/resolve', { method: 'POST', body: { ids: [] } })).status).toBe(400)
  })
})
