import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { getPerson, upsertSlackPerson } from '../domain/people.js'
import {
  addMessage,
  changeStage,
  createRequest,
  findRequestBySlackThread,
  getRequest,
  listActivities,
} from '../domain/requests.js'
import type { PostInput, SlackApi } from './api.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'

function fakeApi() {
  const posts: PostInput[] = []
  let counter = 0
  const api: SlackApi = {
    async postMessage(input) {
      posts.push(input)
      counter += 1
      return `9000.${counter}`
    },
    async openDirectMessage(userId) {
      return `D-${userId}`
    },
    async fetchProfile(userId) {
      return { name: `User ${userId}` }
    },
  }
  return { api, posts }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('slack handlers', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: { inputs: { slackChannelId: 'C0000000001', slackDirectMessages: true } } as never,
    })
  })

  function setup() {
    const { api, posts } = fakeApi()
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com/',
      botUserId: 'U0000000099',
      messages: messagesFor('en'),
    })
    onRequestEvent(handlers.onRequestEvent)
    return { handlers, posts }
  }

  it('creates a request from a channel message and confirms in the thread', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({
      ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000001',
      text: 'Login fails\nI cannot sign in since morning',
    })
    const request = findRequestBySlackThread('C0000000001', '100.1')
    expect(request?.title).toBe('Login fails')
    expect(request?.description).toContain('since morning')
    expect(request?.requesterId).toBe('slack:U0000000001')
    expect(request?.slack?.source).toBe('channel')
    expect(posts[0]?.threadTs).toBe('100.1')
    expect(posts[0]?.text).toContain('https://propolis.example.com/r/REQ-1')
  })

  it('does not duplicate on a redelivered event and ignores bots and other channels', async () => {
    const { handlers } = setup()
    const event = { ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Hello' }
    await handlers.onMessage(event)
    await handlers.onMessage(event)
    await handlers.onMessage({ ...event, ts: '100.2', bot_id: 'B1' })
    await handlers.onMessage({ ...event, ts: '100.3', channel: 'C0000000002' })
    await handlers.onMessage({ ...event, ts: '100.4', subtype: 'channel_join' })
    expect(getRequest('REQ-2')).toBeUndefined()
    expect(getRequest('REQ-1')).toBeDefined()
  })

  it('turns thread replies into messages with the right voice', async () => {
    const { handlers } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    await handlers.onMessage({
      ts: '100.2',
      thread_ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000002',
      text: 'On it',
    })
    await handlers.onMessage({
      ts: '100.3',
      thread_ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000001',
      text: 'Thanks <@U0000000002>',
    })
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => activity.voice)).toEqual(['team', 'requester'])
    expect(messages[1]?.data.text).toBe('Thanks @User U0000000002')
    expect(messages[0]?.origin).toBe('slack')
  })

  it('creates a request from a direct message and replies in that thread', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({
      ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'Need help',
    })
    const request = findRequestBySlackThread('D0000000001', '200.1')
    expect(request?.slack?.source).toBe('dm')
    await handlers.onMessage({
      ts: '200.2',
      thread_ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'More detail',
    })
    expect(listActivities('REQ-1').filter((activity) => activity.kind === 'message')).toHaveLength(1)
    expect(posts).toHaveLength(1)
  })

  it('mirrors board comments to the thread, as the person when a token exists', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Bruno Lima', slackUserToken: 'xoxp-fake' })
    upsertSlackPerson({ slackUserId: 'U0000000003', name: 'Carla', avatarUrl: 'https://example.com/c.png' })
    posts.length = 0

    const withToken = addMessage({
      requestId: 'REQ-1',
      text: 'Checking, cc @Carla & team',
      voice: 'team',
      actorId: 'slack:U0000000002',
      origin: 'board',
    })
    await flush()
    expect(posts[0]?.token).toBe('xoxp-fake')
    expect(posts[0]?.text).toBe('Checking, cc <@U0000000003> &amp; team')
    expect(listActivities('REQ-1').find((activity) => activity.id === withToken?.id)?.slackTs).toBe('9000.2')

    addMessage({
      requestId: 'REQ-1',
      text: 'No token here',
      voice: 'team',
      actorId: 'slack:U0000000003',
      origin: 'board',
    })
    await flush()
    expect(posts[1]?.token).toBeUndefined()
    expect(posts[1]?.username).toBe('Carla')
    expect(posts[1]?.iconUrl).toBe('https://example.com/c.png')

    addMessage({
      requestId: 'REQ-1',
      text: 'From the agent',
      voice: 'agent',
      actorId: 'slack:U0000000002',
      origin: 'agent',
    })
    await flush()
    expect(posts[2]?.token).toBeUndefined()
    expect(posts[2]?.username).toBeUndefined()
  })

  it('posts agent answers with the agent Slack name and icon when the board sets them', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        agent: {
          enabled: false,
          name: 'Product agent',
          endpoint: 'https://agents.example.com/messages',
          slackUsername: 'Product agent',
          slackIconUrl: 'https://example.com/agent.png',
        },
      } as never,
    })
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    addMessage({ requestId: 'REQ-1', text: 'Answer', voice: 'agent', origin: 'agent' })
    await flush()
    expect(posts[0]).toMatchObject({ username: 'Product agent', iconUrl: 'https://example.com/agent.png' })
  })

  it('opens requests from top-level posts of the bots the board accepts, reading their blocks', async () => {
    updateBoard('tech', {
      settings: { inputs: { slackChannelId: 'C0000000001', slackBotUserIds: ['U0000000005'] } } as never,
    })
    const { handlers, posts } = setup()
    const form = {
      ts: '300.1',
      channel: 'C0000000001',
      user: 'U0000000005',
      bot_id: 'B0000000005',
      text: '*Export fails*  *Name* Ana',
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: '*Export fails*' } },
        { type: 'section', text: { type: 'mrkdwn', text: '*Name*\nAna &amp; Bia' } },
        { type: 'image', image_url: 'https://files.example.com/a.png', alt_text: 'a.png' },
      ],
    }
    await handlers.onMessage(form)
    const request = findRequestBySlackThread('C0000000001', '300.1')
    expect(request?.title).toBe('Export fails')
    expect(request?.description).toContain('*Name*\nAna & Bia')
    expect(request?.description).toContain('<https://files.example.com/a.png|a.png>')
    expect(request?.requesterId).toBe('slack:U0000000005')
    expect(posts[0]?.threadTs).toBe('300.1')

    await handlers.onMessage({ ...form, ts: '300.2', thread_ts: '300.1', text: 'bot reply', blocks: [] })
    await handlers.onMessage({ ...form, ts: '300.3', user: 'U0000000006', bot_id: 'B0000000006' })
    await handlers.onMessage({ ...form, ts: '300.4', channel: 'C0000000002' })
    expect(
      listActivities(request?.id as string).filter((activity) => activity.kind === 'message'),
    ).toHaveLength(0)
    expect(findRequestBySlackThread('C0000000001', '300.3')).toBeUndefined()
    expect(getRequest('REQ-2')).toBeUndefined()
  })

  it('does not mirror slack-origin messages or requests without a thread, and does not echo its own post', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    addMessage({ requestId: 'REQ-1', text: 'From slack', voice: 'team', origin: 'slack', slackTs: '100.5' })
    createRequest({ boardId: 'tech', title: 'Board only', requesterId: 'slack:U1' })
    addMessage({ requestId: 'REQ-2', text: 'No thread', voice: 'team', origin: 'board' })
    await flush()
    expect(posts).toHaveLength(0)

    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Bruno', slackUserToken: 'xoxp-fake' })
    addMessage({
      requestId: 'REQ-1',
      text: 'Reply',
      voice: 'team',
      actorId: 'slack:U0000000002',
      origin: 'board',
    })
    await handlers.onMessage({
      ts: '9000.2',
      thread_ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000002',
      text: 'Reply',
    })
    await flush()
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => activity.data.text)).toEqual(['From slack', 'Reply'])
  })

  it('posts a note when a request closes', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    changeStage({ requestId: 'REQ-1', stage: 'done', resolution: 'resolved', actorId: 'slack:U0000000001' })
    await flush()
    expect(posts[0]?.text).toBe('This request was resolved by User U0000000001.')
    expect(posts[0]?.threadTs).toBe('100.1')
  })

  it('skips the close note when the board turns it off', async () => {
    updateBoard('tech', {
      settings: { inputs: { slackChannelId: 'C0000000001' }, rules: { closeNoticeInThread: false } } as never,
    })
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    changeStage({ requestId: 'REQ-1', stage: 'done', resolution: 'resolved' })
    await flush()
    expect(posts).toHaveLength(0)
  })

  it('implements the notifier port', async () => {
    const { handlers, posts } = setup()
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'Dora' })
    await handlers.notifier.sendDirectMessage('slack:U0000000004', 'Hello')
    expect(posts[0]).toMatchObject({ channel: 'D-U0000000004', text: 'Hello' })
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    await handlers.notifier.postToRequestThread('REQ-1', 'Nudge')
    expect(posts.at(-1)).toMatchObject({ channel: 'C0000000001', threadTs: '100.1', text: 'Nudge' })
    expect(getPerson('slack:U0000000004')?.name).toBe('Dora')
  })

  it('uses Portuguese strings for LOCALE=pt-BR', () => {
    expect(messagesFor('pt-BR').requestCreated('REQ-1', 'https://x')).toContain('Pedido REQ-1 criado')
    expect(messagesFor(undefined).requestCreated('REQ-1', 'https://x')).toContain('Request REQ-1 created')
  })
})
