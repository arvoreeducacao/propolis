import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { findRequestBySlackThread, listActivities } from '../domain/requests.js'
import type { AgentTriage } from '../domain/types.js'
import { boardSettingsSchema } from '../server/schemas.js'
import type { PostInput, SlackApi } from './api.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'

const CHANNEL = 'C0000000001'
const TRIAGE_URL = 'https://models.example.com/v1'

const TRIAGE: AgentTriage = {
  enabled: true,
  classifiers: [
    { kind: 'decisions', model: 'decision-model' },
    { kind: 'chat', model: 'small-model' },
  ],
  questions: [],
  intakeQuestions: [
    {
      name: 'announcement',
      instructions: 'Is the message a notice to the channel, with nothing asked of the team?',
    },
    { name: 'chatter', instructions: 'Is the message people talking to each other, with no request?' },
  ],
  threshold: 0.9,
}

function decisionsReply(probabilities: Record<string, number>): Response {
  return new Response(
    JSON.stringify({
      answers: Object.entries(probabilities).map(([name, probability]) => ({
        type: 'predicate',
        name,
        probability,
      })),
    }),
    { status: 200 },
  )
}

function classifiers(decisions: () => Response, chat?: () => Response) {
  return vi.fn(async (url: string | URL | Request) => {
    const address = String(url)
    if (address.endsWith('/decisions')) return decisions()
    if (address.endsWith('/chat/completions') && chat) return chat()
    return new Response('not found', { status: 404 })
  })
}

function fakeApi() {
  const posts: PostInput[] = []
  const api: SlackApi = {
    async postMessage(input) {
      posts.push(input)
      return `9000.${posts.length}`
    },
    async openDirectMessage(userId) {
      return `D-${userId}`
    },
    async fetchProfile(userId) {
      return { name: `User ${userId}` }
    },
    async permalink(channel, ts) {
      return `https://slack.example.com/archives/${channel}/p${ts.replace('.', '')}`
    },
    async downloadFile(url) {
      return new TextEncoder().encode(url)
    },
    async uploadFiles() {
      return []
    },
    async threadRoot(_channel, threadTs) {
      return threadTs === '300.1' ? 'Who checks the new <@U0000000002> titles?' : undefined
    },
  }
  return { api, posts }
}

function makeBoard(triage: AgentTriage | undefined, extraInputs: Record<string, unknown> = {}) {
  createBoard({
    id: 'content',
    name: 'Content',
    prefix: 'CONT-',
    settings: {
      inputs: { slackChannelId: CHANNEL, slackDirectMessages: true, ...extraInputs },
      agent: {
        enabled: true,
        name: 'Helper Bot',
        slackUsername: 'Helper',
        endpoint: 'https://agent.example.com/messages',
        ...(triage ? { triage } : {}),
      },
    } as never,
  })
}

function setup(triageFetch: typeof fetch) {
  const { api, posts } = fakeApi()
  const handlers = createHandlers({
    api,
    baseUrl: 'https://propolis.example.com/',
    botUserId: 'U0000000099',
    messages: messagesFor('en'),
    triageFetch,
  })
  onRequestEvent(handlers.onRequestEvent)
  return { handlers, posts }
}

const ANNOUNCEMENT = 'From now on every request goes through Propolis. Any doubt, ask here.'

describe('intake triage before a channel message opens a request', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    process.env.AGENT_TRIAGE_URL = TRIAGE_URL
    process.env.AGENT_TRIAGE_API_KEY = 'triage-key'
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    delete process.env.AGENT_TRIAGE_URL
    delete process.env.AGENT_TRIAGE_API_KEY
    vi.restoreAllMocks()
  })

  it('opens no request and posts nothing when an intake question reaches the threshold', async () => {
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.97, chatter: 0.1 }))
    const { handlers, posts } = setup(triageFetch)
    await handlers.onMessage({ ts: '100.1', channel: CHANNEL, user: 'U0000000001', text: ANNOUNCEMENT })
    expect(findRequestBySlackThread(CHANNEL, '100.1')).toBeUndefined()
    expect(posts).toEqual([])
    expect(triageFetch).toHaveBeenCalledTimes(1)
    const [url, init] = triageFetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${TRIAGE_URL}/decisions`)
    const body = JSON.parse(init.body as string)
    expect(body.model).toBe('decision-model')
    expect(body.input).toContain('Board: Content')
    expect(body.input).toContain('New message from User U0000000001:')
    expect(body.input).toContain(ANNOUNCEMENT)
    expect(body.questions.map((question: { name: string }) => question.name)).toEqual([
      'announcement',
      'chatter',
    ])
  })

  it('opens the request when no intake question reaches the threshold', async () => {
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.4, chatter: 0.1 }))
    const { handlers, posts } = setup(triageFetch)
    await handlers.onMessage({
      ts: '100.1',
      channel: CHANNEL,
      user: 'U0000000001',
      text: 'Can you review the new book page?',
    })
    expect(findRequestBySlackThread(CHANNEL, '100.1')?.id).toBe('CONT-1')
    expect(posts[0]?.text).toContain('CONT-1')
  })

  it.each([
    ['names the agent', { text: `Helper, ${ANNOUNCEMENT}` }],
    [
      'carries a file',
      {
        text: ANNOUNCEMENT,
        files: [{ id: 'F1', name: 'a.pdf', url_private: 'https://files.slack.com/a.pdf' }],
      },
    ],
  ])('opens the request without asking the classifier when the message %s', async (_case, message) => {
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.1 }))
    const { handlers } = setup(triageFetch)
    await handlers.onMessage({ ts: '100.1', channel: CHANNEL, user: 'U0000000001', ...message })
    expect(findRequestBySlackThread(CHANNEL, '100.1')).toBeDefined()
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it('uses the next classifier when the first fails, and opens the request when every one fails', async () => {
    makeBoard(TRIAGE)
    const held = classifiers(
      () => new Response('boom', { status: 500 }),
      () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"announcement":0.95,"chatter":0.1}' } }] }),
          { status: 200 },
        ),
    )
    const first = setup(held)
    await first.handlers.onMessage({ ts: '100.1', channel: CHANNEL, user: 'U0000000001', text: ANNOUNCEMENT })
    expect(findRequestBySlackThread(CHANNEL, '100.1')).toBeUndefined()
    expect(held).toHaveBeenCalledTimes(2)

    const broken = classifiers(() => new Response('boom', { status: 500 }))
    const second = setup(broken)
    await second.handlers.onMessage({
      ts: '100.2',
      channel: CHANNEL,
      user: 'U0000000001',
      text: ANNOUNCEMENT,
    })
    expect(findRequestBySlackThread(CHANNEL, '100.2')).toBeDefined()
  })

  it('opens the request when the server has no triage address', async () => {
    delete process.env.AGENT_TRIAGE_URL
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.1 }))
    const { handlers } = setup(triageFetch)
    await handlers.onMessage({ ts: '100.1', channel: CHANNEL, user: 'U0000000001', text: ANNOUNCEMENT })
    expect(findRequestBySlackThread(CHANNEL, '100.1')).toBeDefined()
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['triage is off', { ...TRIAGE, enabled: false }],
    [
      'the board has no intake questions',
      { ...TRIAGE, intakeQuestions: undefined, questions: TRIAGE.intakeQuestions ?? [] },
    ],
  ])('screens nothing when %s', async (_case, triage) => {
    makeBoard(triage)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.1 }))
    const { handlers } = setup(triageFetch)
    await handlers.onMessage({ ts: '100.1', channel: CHANNEL, user: 'U0000000001', text: ANNOUNCEMENT })
    expect(findRequestBySlackThread(CHANNEL, '100.1')).toBeDefined()
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it('does not screen direct messages nor the posts of accepted bots', async () => {
    makeBoard(TRIAGE, { slackBotUserIds: ['U0000000005'] })
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.1 }))
    const { handlers } = setup(triageFetch)
    await handlers.onMessage({
      ts: '200.1',
      channel: CHANNEL,
      user: 'U0000000005',
      bot_id: 'B0000000005',
      text: ANNOUNCEMENT,
    })
    expect(findRequestBySlackThread(CHANNEL, '200.1')).toBeDefined()
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it('opens the request without screening when the message mentions the bot', async () => {
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.99 }))
    const { handlers } = setup(triageFetch)
    await handlers.onMessage({
      ts: '250.1',
      channel: CHANNEL,
      user: 'U0000000001',
      text: `<@U0000000099> ${ANNOUNCEMENT}`,
    })
    expect(findRequestBySlackThread(CHANNEL, '250.1')).toBeDefined()
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it('turns a thread into a request when a reply there mentions the bot', async () => {
    makeBoard(TRIAGE)
    const triageFetch = classifiers(() => decisionsReply({ announcement: 0.99, chatter: 0.99 }))
    const { handlers, posts } = setup(triageFetch)
    await handlers.onMessage({
      ts: '300.2',
      thread_ts: '300.1',
      channel: CHANNEL,
      user: 'U0000000001',
      text: '<@U0000000099> can you take this one?',
    })
    const request = findRequestBySlackThread(CHANNEL, '300.1')
    expect(request?.requesterId).toBe('slack:U0000000001')
    expect(request?.title).toBe('Who checks the new @User U0000000002 titles?')
    expect(request?.description).toContain('can you take this one?')
    expect(request?.description).toContain('> Who checks the new @User U0000000002 titles?')
    expect(posts.map((post) => post.threadTs)).toEqual(['300.1'])
    expect(triageFetch).not.toHaveBeenCalled()
  })

  it('leaves a thread alone when a reply there does not mention the bot', async () => {
    makeBoard(TRIAGE)
    const { handlers, posts } = setup(classifiers(() => decisionsReply({ announcement: 0.1, chatter: 0.1 })))
    await handlers.onMessage({
      ts: '300.2',
      thread_ts: '300.1',
      channel: CHANNEL,
      user: 'U0000000001',
      text: '<@U0000000002> can you take this one?',
    })
    expect(findRequestBySlackThread(CHANNEL, '300.1')).toBeUndefined()
    expect(posts).toEqual([])
  })

  it('opens a request from any reply in an unknown thread when the board takes thread replies', async () => {
    makeBoard(TRIAGE, { slackThreadReplies: true })
    const probabilities = { announcement: 0.1, chatter: 0.97 }
    const { handlers } = setup(classifiers(() => decisionsReply(probabilities)))
    const reply = { thread_ts: '300.1', channel: CHANNEL, user: 'U0000000001' }
    await handlers.onMessage({ ...reply, ts: '300.2', text: 'Thank you!' })
    await handlers.onMessage({ ...reply, ts: '300.25', bot_id: 'B0000000007', text: 'Thank you!' })
    expect(findRequestBySlackThread(CHANNEL, '300.1')).toBeUndefined()
    probabilities.chatter = 0.1
    await Promise.all([
      handlers.onMessage({ ...reply, ts: '300.3', text: 'It broke again' }),
      handlers.onMessage({ ...reply, ts: '300.4', text: 'Same error as before' }),
    ])
    const request = findRequestBySlackThread(CHANNEL, '300.1')
    expect(request?.id).toBe('CONT-1')
    const later = listActivities('CONT-1').filter((activity) => activity.kind === 'message')
    expect(later.map((activity) => activity.data.text)).toEqual(['Same error as before'])
  })

  it('does not open a request from a mention on a board without an agent', async () => {
    createBoard({
      id: 'plain',
      name: 'Plain',
      prefix: 'PL-',
      settings: { inputs: { slackChannelId: CHANNEL } } as never,
    })
    const { handlers } = setup(classifiers(() => decisionsReply({})))
    await handlers.onMessage({
      ts: '300.2',
      thread_ts: '300.1',
      channel: CHANNEL,
      user: 'U0000000001',
      text: '<@U0000000099> can you take this one?',
    })
    expect(findRequestBySlackThread(CHANNEL, '300.1')).toBeUndefined()
  })

  it('accepts a triage with only intake questions and rejects one with no question at all', () => {
    const agent = { enabled: true, name: 'Helper', endpoint: 'https://agent.example.com/messages' }
    const settings = (triage: unknown) => ({ ...defaultSettings(), agent: { ...agent, triage } })
    expect(boardSettingsSchema.safeParse(settings(TRIAGE)).success).toBe(true)
    expect(boardSettingsSchema.safeParse(settings({ ...TRIAGE, intakeQuestions: [] })).success).toBe(false)
  })
})
