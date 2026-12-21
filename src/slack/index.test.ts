import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAgentProgress, watchAgentResponse } from '../agents/progress.js'
import type { Config } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { findApproval, requestApproval } from '../domain/approvals.js'
import { createBoard, getBoard, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { assignOwner, createRequest, findRequestBySlackThread, listActivities } from '../domain/requests.js'
import { proposeWrites } from '../writes/flow.js'
import { getWriteProposal } from '../writes/proposals.js'
import { APPROVE_ACTION, approvalButtonValue, DECLINE_ACTION } from './approval-card.js'
import { setSlackDirectory } from './directory.js'
import { OPEN_REQUEST_ACTION, PASS_ACTION, RESOLVE_ACTION } from './handlers.js'
import { type SlackApp, startSlack } from './index.js'
import { setRelayedMessageHandler } from './relay.js'
import { GLOBAL_SHORTCUT, MESSAGE_SHORTCUT, SLASH_COMMAND } from './shortcuts.js'
import { CANCEL_WRITES_ACTION, CONFIRM_WRITES_ACTION } from './write-card.js'

const TECH_CHANNEL = 'C0TECH0001'
const PRODUCT_CHANNEL = 'C0PROD0001'

type Handler = (args: Record<string, unknown>) => Promise<void>

interface FakeApp {
  token: string
  appToken: string
  started: boolean
  events: Map<string, Handler>
  actions: Map<string, Handler>
  shortcuts: Map<string, Handler>
  commands: Map<string, Handler>
  views: unknown[]
  posts: Record<string, unknown>[]
  updates: Record<string, unknown>[]
}

function fakeFactory(apps: FakeApp[], failingTokens: string[] = []) {
  return (options: { token: string; appToken: string }): SlackApp => {
    const fake: FakeApp = {
      ...options,
      started: false,
      events: new Map(),
      actions: new Map(),
      shortcuts: new Map(),
      commands: new Map(),
      views: [],
      posts: [],
      updates: [],
    }
    apps.push(fake)
    const client = {
      token: options.token,
      auth: {
        async test() {
          if (failingTokens.includes(options.token)) throw new Error('invalid_auth')
          return { user_id: `U-${options.token}` }
        },
      },
      chat: {
        async postMessage(args: Record<string, unknown>) {
          fake.posts.push(args)
          return { ts: `${fake.posts.length}.0` }
        },
        async getPermalink() {
          return { permalink: 'https://slack.example.com/archives/p1' }
        },
        async update(args: Record<string, unknown>) {
          fake.updates.push(args)
          return { ok: true }
        },
      },
      views: {
        async open(args: { view: unknown }) {
          fake.views.push(args.view)
          return { ok: true }
        },
      },
      conversations: {
        async open({ users }: { users: string }) {
          return { channel: { id: `D-${users}` } }
        },
      },
      users: {
        async info({ user }: { user: string }) {
          return {
            user: {
              id: user,
              real_name: `User ${user}`,
              profile: { email: `${user.toLowerCase()}@example.com` },
            },
          }
        },
        async list() {
          return { members: [] }
        },
      },
    }
    return {
      client,
      event: (name: string, handler: Handler) => fake.events.set(name, handler),
      action: (id: string, handler: Handler) => fake.actions.set(id, handler),
      shortcut: (id: string, handler: Handler) => fake.shortcuts.set(id, handler),
      command: (name: string, handler: Handler) => fake.commands.set(name, handler),
      view: () => undefined,
      start: async () => {
        fake.started = true
      },
    } as unknown as SlackApp
  }
}

const config = {
  port: 3000,
  dataDir: 'data',
  baseUrl: 'https://propolis.example.com',
  sessionSecret: 'test',
  slack: { botToken: 'xoxb-main', appToken: 'xapp-main' },
} as Config

async function deliver(app: FakeApp | undefined, event: Record<string, unknown>): Promise<void> {
  await app?.events.get('message')?.({ event })
}

describe('startSlack', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    process.env.PROPOLIS_SLACK_TEST_TECH_BOT_TOKEN = 'xoxb-tech'
    process.env.PROPOLIS_SLACK_TEST_TECH_APP_TOKEN = 'xapp-tech'
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'PED-',
      settings: {
        inputs: {
          slackChannelId: TECH_CHANNEL,
          slackDirectMessages: true,
          slackApp: { botTokenEnv: 'PROPOLIS_SLACK_TEST_TECH_BOT_TOKEN', appTokenEnv: 'PROPOLIS_SLACK_TEST_TECH_APP_TOKEN' },
        },
      } as never,
    })
    createBoard({
      id: 'produto',
      name: 'Produto',
      prefix: 'PRD-',
      settings: { inputs: { slackChannelId: PRODUCT_CHANNEL } } as never,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    setRelayedMessageHandler(undefined)
    setSlackDirectory(undefined)
    clearRequestEventListeners()
    delete process.env.PROPOLIS_SLACK_TEST_TECH_BOT_TOKEN
    delete process.env.PROPOLIS_SLACK_TEST_TECH_APP_TOKEN
  })

  it('opens a second Socket Mode connection for a board with its own app', async () => {
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps))
    const [main, tech] = apps
    expect(apps).toHaveLength(2)
    expect(main).toMatchObject({ token: 'xoxb-main', appToken: 'xapp-main', started: true })
    expect(tech).toMatchObject({ token: 'xoxb-tech', appToken: 'xapp-tech', started: true })
    expect([...(main?.shortcuts.keys() ?? [])]).toEqual([GLOBAL_SHORTCUT, MESSAGE_SHORTCUT])
    expect(tech?.shortcuts.size).toBe(0)
    expect([...(tech?.actions.keys() ?? [])]).toEqual([
      OPEN_REQUEST_ACTION,
      RESOLVE_ACTION,
      PASS_ACTION,
      APPROVE_ACTION,
      DECLINE_ACTION,
      CONFIRM_WRITES_ACTION,
      CANCEL_WRITES_ACTION,
    ])

    await deliver(main, { ts: '100.1', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Main app' })
    expect(findRequestBySlackThread(TECH_CHANNEL, '100.1')).toBeUndefined()

    await deliver(tech, { ts: '100.2', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Board app' })
    expect(findRequestBySlackThread(TECH_CHANNEL, '100.2')?.boardId).toBe('tech')
    expect(tech?.posts.at(-1)).toMatchObject({ channel: TECH_CHANNEL, thread_ts: '100.2' })

    await deliver(tech, { ts: '100.3', channel: PRODUCT_CHANNEL, user: 'U0PERSON1', text: 'Board app' })
    await deliver(main, { ts: '100.4', channel: PRODUCT_CHANNEL, user: 'U0PERSON1', text: 'Main app' })
    expect(findRequestBySlackThread(PRODUCT_CHANNEL, '100.3')).toBeUndefined()
    expect(findRequestBySlackThread(PRODUCT_CHANNEL, '100.4')?.boardId).toBe('produto')
    expect(main?.posts.at(-1)).toMatchObject({ channel: PRODUCT_CHANNEL, thread_ts: '100.4' })
  })

  it('stops the board agent when someone presses stop in a thread of the board app', async () => {
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps))
    const [main, tech] = apps
    expect(main?.events.has('agent_session_stopped')).toBe(true)
    await deliver(tech, { ts: '100.2', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Export is empty' })
    const request = findRequestBySlackThread(TECH_CHANNEL, '100.2')
    const board = getBoard('tech')
    if (!request || !board) throw new Error('expected the request')
    const agent = {
      enabled: true,
      name: 'Helper',
      endpoint: 'https://agents.example.com/v1',
      model: 'support',
    }
    updateBoard('tech', { settings: { ...board.settings, agent } })
    const cancels: string[] = []
    configureAgentProgress(config, {
      pollMs: 60_000,
      slackFetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch,
      agentFetch: (async (url: string | URL | Request) => {
        cancels.push(String(url))
        return Response.json({ id: 'resp_9', status: 'cancelled' })
      }) as unknown as typeof fetch,
    })
    watchAgentResponse(request, agent, 'resp_9')

    await tech?.events.get('agent_session_stopped')?.({
      event: { channel: TECH_CHANNEL, thread_ts: '100.2', user: 'U0PERSON1' },
    })
    expect(cancels).toEqual(['https://agents.example.com/v1/responses/resp_9/cancel'])
    const note = listActivities(request.id).find((activity) => activity.kind === 'internal_note')
    expect(String(note?.data.text)).toMatch(/stopped Helper in Slack/)
  })

  it('answers the slash command on the main app only, with the form of the channel board', async () => {
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps))
    const [main, tech] = apps
    expect([...(main?.commands.keys() ?? [])]).toEqual([SLASH_COMMAND])
    expect(tech?.commands.size).toBe(0)
    let acked = false
    await main?.commands.get(SLASH_COMMAND)?.({
      ack: async () => {
        acked = true
      },
      command: { trigger_id: 'trigger-1', channel_id: PRODUCT_CHANNEL, text: 'Export is slow' },
    })
    expect(acked).toBe(true)
    const view = main?.views[0] as { private_metadata?: string } | undefined
    expect(JSON.parse(view?.private_metadata ?? '{}')).toEqual({ boardId: 'produto' })
  })

  it('keeps the board on the main connection when its own app cannot connect', async () => {
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps, ['xoxb-tech']))
    const [main, tech] = apps
    expect(main?.started).toBe(true)
    expect(tech?.started).toBe(false)
    await deliver(main, { ts: '100.1', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Main app' })
    expect(findRequestBySlackThread(TECH_CHANNEL, '100.1')?.boardId).toBe('tech')
  })

  it('opens a single connection when no board has its own Socket Mode app', async () => {
    delete process.env.PROPOLIS_SLACK_TEST_TECH_APP_TOKEN
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps))
    expect(apps).toHaveLength(1)
    await deliver(apps[0], { ts: '100.1', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Main app' })
    expect(findRequestBySlackThread(TECH_CHANNEL, '100.1')?.boardId).toBe('tech')
  })

  describe('approval buttons', () => {
    const OWNER = 'slack:U0000000010'

    function pendingApproval() {
      upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Owner' })
      upsertSlackPerson({ slackUserId: 'U0000000012', name: 'Outsider' })
      createBoard({
        id: 'ops',
        name: 'Ops',
        prefix: 'OPS-',
        settings: { rotation: [{ personId: OWNER }], rules: { timeZone: 'America/Sao_Paulo' } } as never,
      })
      const request = createRequest({ boardId: 'ops', title: 'Change data', requesterId: 'slack:U1' })
      assignOwner({ requestId: request.id, ownerId: OWNER })
      return requestApproval({
        requestId: request.id,
        title: 'Change one row',
        text: 'Sets the name back on one record.',
        requestedBy: 'helper',
      })
    }

    async function click(app: FakeApp | undefined, actionId: string, user: string, value: string) {
      const responses: Record<string, unknown>[] = []
      let acked = false
      await app?.actions.get(actionId)?.({
        ack: async () => {
          acked = true
        },
        body: { user: { id: user } },
        action: { value },
        respond: async (message: Record<string, unknown>) => {
          responses.push(message)
        },
      })
      return { acked, responses }
    }

    it('records the decision of the owner and replaces the buttons with who decided', async () => {
      const apps: FakeApp[] = []
      await startSlack(config, fakeFactory(apps))
      const approval = pendingApproval()
      const { acked, responses } = await click(
        apps[0],
        APPROVE_ACTION,
        'U0000000010',
        approvalButtonValue(approval),
      )
      expect(acked).toBe(true)
      expect(findApproval(approval.requestId, approval.approvalId)?.status).toBe('approved')
      expect(responses).toHaveLength(1)
      const blocks = responses[0]?.blocks as { type: string; elements?: { text?: string }[] }[]
      expect(responses[0]?.replace_original).toBe(true)
      expect(blocks.some((block) => block.type === 'actions')).toBe(false)
      expect(JSON.stringify(blocks)).toMatch(/Approved by you at \d{2}:\d{2}/)
    })

    it('names who decided when the card sits in the request thread', async () => {
      const apps: FakeApp[] = []
      await startSlack(config, fakeFactory(apps))
      const approval = pendingApproval()
      const { responses } = await click(
        apps[0],
        DECLINE_ACTION,
        'U0000000010',
        approvalButtonValue(approval, true),
      )
      expect(findApproval(approval.requestId, approval.approvalId)?.status).toBe('declined')
      const blocks = JSON.stringify(responses[0]?.blocks)
      expect(blocks).toMatch(/Declined by <@U0000000010> at \d{2}:\d{2}/)
      expect(blocks).not.toContain('only you can approve')
    })

    it('answers privately and changes nothing for anyone else or a second click', async () => {
      const apps: FakeApp[] = []
      await startSlack(config, fakeFactory(apps))
      const approval = pendingApproval()
      const value = approvalButtonValue(approval)
      const outsider = await click(apps[1], APPROVE_ACTION, 'U0000000012', value)
      expect(outsider.responses[0]).toMatchObject({
        response_type: 'ephemeral',
        replace_original: false,
        text: 'Only Owner can decide this approval.',
      })
      expect(findApproval(approval.requestId, approval.approvalId)?.status).toBe('pending')

      await click(apps[1], DECLINE_ACTION, 'U0000000010', value)
      const again = await click(apps[0], APPROVE_ACTION, 'U0000000010', value)
      expect(again.responses[0]).toMatchObject({
        response_type: 'ephemeral',
        text: 'This approval was already decided.',
      })
      expect(findApproval(approval.requestId, approval.approvalId)?.status).toBe('declined')
    })

    it('ignores a click without a readable value', async () => {
      const apps: FakeApp[] = []
      await startSlack(config, fakeFactory(apps))
      const { acked, responses } = await click(apps[0], APPROVE_ACTION, 'U0000000010', 'not json')
      expect(acked).toBe(true)
      expect(responses).toHaveLength(0)
    })
  })

  describe('write cards', () => {
    const OMS_CHANNEL = 'C0OMS00001'
    const KEY_ENV = 'PROPOLIS_WRITES_SLACK_TEST_KEY'

    beforeEach(() => {
      process.env.WRITES_ALLOWED_HOSTS = 'backend.test'
      process.env[KEY_ENV] = 'service-key'
      upsertSlackPerson({ slackUserId: 'U0000000020', name: 'Ana' })
      upsertSlackPerson({ slackUserId: 'U0000000021', name: 'Operator' })
      createBoard({
        id: 'oms',
        name: 'OMS',
        prefix: 'OMS-',
        settings: {
          inputs: { slackChannelId: OMS_CHANNEL },
          rotation: [],
          rules: { operators: ['slack:U0000000021'], timeZone: 'America/Sao_Paulo' },
          writes: {
            enabled: true,
            name: 'Orders',
            baseUrl: 'http://backend.test:3001',
            pathPrefix: '/api/admin/orders/',
            keyEnv: KEY_ENV,
            keyHeader: 'x-service-key',
            actorEmailHeader: 'x-actor-email',
          },
        } as never,
      })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      delete process.env.WRITES_ALLOWED_HOSTS
      delete process.env[KEY_ENV]
    })

    async function click(app: FakeApp | undefined, actionId: string, user: string, value: string) {
      const responses: Record<string, unknown>[] = []
      await app?.actions.get(actionId)?.({
        ack: async () => undefined,
        body: { user: { id: user } },
        action: { value },
        respond: async (message: Record<string, unknown>) => {
          responses.push(message)
        },
      })
      return responses
    }

    it('posts the card in the thread, refuses others and runs the calls with the e-mail from Slack', async () => {
      const apps: FakeApp[] = []
      await startSlack(config, fakeFactory(apps))
      const main = apps[0] as FakeApp
      const request = createRequest({
        boardId: 'oms',
        title: 'Swap the book',
        requesterId: 'slack:U0000000020',
        slack: { channel: OMS_CHANNEL, threadTs: '500.1', source: 'channel' },
      })
      const proposal = await proposeWrites({
        requestId: request.id,
        label: 'Swap SKU 869 for 552 on purchase 125',
        calls: [{ method: 'PUT', path: '/api/admin/orders/purchases/125/items', body: { items: [] } }],
        proposedBy: 'orders-agent',
      })
      const card = main.posts.at(-1) as { channel: string; thread_ts: string; blocks: unknown[] }
      expect(card).toMatchObject({ channel: OMS_CHANNEL, thread_ts: '500.1' })
      expect(JSON.stringify(card.blocks)).toContain(CONFIRM_WRITES_ACTION)
      expect(JSON.stringify(card.blocks)).toContain('1. `PUT /api/admin/orders/purchases/125/items`')
      expect(JSON.stringify(card.blocks)).toContain('<@U0000000020>')

      const outsider = await click(main, CONFIRM_WRITES_ACTION, 'U0000000021', proposal.id)
      expect(outsider[0]).toMatchObject({
        response_type: 'ephemeral',
        text: 'Only the person who opened the request can confirm this change. Your click was not recorded.',
      })

      const sent: { url: string; headers: Record<string, string> }[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
          sent.push({ url, headers: init.headers as Record<string, string> })
          return new Response('{}', { status: 200 })
        }),
      )
      const confirmed = await click(main, CONFIRM_WRITES_ACTION, 'U0000000020', proposal.id)
      expect(confirmed).toHaveLength(0)
      expect(sent).toEqual([
        {
          url: 'http://backend.test:3001/api/admin/orders/purchases/125/items',
          headers: expect.objectContaining({ 'x-actor-email': 'u0000000020@example.com' }),
        },
      ])
      expect(getWriteProposal(proposal.id)?.status).toBe('done')
      expect(JSON.stringify(main.updates.at(-1))).toContain('Done. Confirmed by <@U0000000020>.')
      const again = await click(main, CANCEL_WRITES_ACTION, 'U0000000021', proposal.id)
      expect(again[0]?.text).toMatch(/already confirmed, cancelled or expired/)
    })
  })
})
