import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { findRequestBySlackThread } from '../domain/requests.js'
import { setSlackDirectory } from './directory.js'
import { OPEN_REQUEST_ACTION, PASS_ACTION, RESOLVE_ACTION } from './handlers.js'
import { type SlackApp, startSlack } from './index.js'
import { setRelayedMessageHandler } from './relay.js'
import { GLOBAL_SHORTCUT, MESSAGE_SHORTCUT, SLASH_COMMAND } from './shortcuts.js'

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
          return { user: { id: user, real_name: `User ${user}` } }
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
    process.env.TEST_TECH_BOT_TOKEN = 'xoxb-tech'
    process.env.TEST_TECH_APP_TOKEN = 'xapp-tech'
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'PED-',
      settings: {
        inputs: {
          slackChannelId: TECH_CHANNEL,
          slackDirectMessages: true,
          slackApp: { botTokenEnv: 'TEST_TECH_BOT_TOKEN', appTokenEnv: 'TEST_TECH_APP_TOKEN' },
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
    delete process.env.TEST_TECH_BOT_TOKEN
    delete process.env.TEST_TECH_APP_TOKEN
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
    expect([...(tech?.actions.keys() ?? [])]).toEqual([OPEN_REQUEST_ACTION, RESOLVE_ACTION, PASS_ACTION])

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
    delete process.env.TEST_TECH_APP_TOKEN
    const apps: FakeApp[] = []
    await startSlack(config, fakeFactory(apps))
    expect(apps).toHaveLength(1)
    await deliver(apps[0], { ts: '100.1', channel: TECH_CHANNEL, user: 'U0PERSON1', text: 'Main app' })
    expect(findRequestBySlackThread(TECH_CHANNEL, '100.1')?.boardId).toBe('tech')
  })
})
