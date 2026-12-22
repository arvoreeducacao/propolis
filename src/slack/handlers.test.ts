import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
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
import type { PostInput, SlackApi, UploadInput } from './api.js'
import { setSlackDirectory } from './directory.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'

const BOT_USERS = new Set(['U0000000005', 'U0000000006'])

function fakeApi() {
  const posts: PostInput[] = []
  const uploads: UploadInput[] = []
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
      return { name: `User ${userId}`, ...(BOT_USERS.has(userId) ? { isBot: true } : {}) }
    },
    async permalink(channel, ts) {
      return `https://slack.example.com/archives/${channel}/p${ts.replace('.', '')}`
    },
    async downloadFile(url) {
      return url.includes('broken') ? undefined : new TextEncoder().encode(url)
    },
    async uploadFiles(input) {
      uploads.push(input)
      return input.files.map((file) => ({
        name: file.name,
        url: `https://files.example.com/channel/${file.name}`,
      }))
    },
  }
  return { api, posts, uploads }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('slack handlers', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: { inputs: { slackChannelId: 'C0000000001', slackDirectMessages: true } } as never,
    })
  })

  function setup() {
    const { api, posts, uploads } = fakeApi()
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com/',
      botUserId: 'U0000000099',
      messages: messagesFor('en'),
    })
    onRequestEvent(handlers.onRequestEvent)
    return { handlers, posts, uploads }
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

  it('keeps the files of a channel message and of a thread reply as attachments', async () => {
    const { handlers } = setup()
    await handlers.onMessage({
      ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000001',
      text: 'The report page is blank',
      files: [
        {
          name: 'blank.png',
          url_private: 'https://files.slack.com/files-pri/T1-F1/blank.png',
          mimetype: 'image/png',
          size: 2048,
        },
      ],
    })
    await handlers.onMessage({
      ts: '100.2',
      thread_ts: '100.1',
      channel: 'C0000000001',
      user: 'U0000000001',
      text: 'Here is the export',
      files: [
        {
          name: 'export.csv',
          url_private: 'https://files.slack.com/files-pri/T1-F2/export.csv',
          mimetype: 'text/csv',
          size: 64,
        },
      ],
    })
    expect(getRequest('REQ-1')?.attachments).toEqual([
      {
        name: 'blank.png',
        url: 'https://files.slack.com/files-pri/T1-F1/blank.png',
        mimetype: 'image/png',
        size: 2048,
      },
    ])
    const reply = listActivities('REQ-1').find((activity) => activity.kind === 'message')
    expect(reply?.data.attachments).toEqual([
      {
        name: 'export.csv',
        url: 'https://files.slack.com/files-pri/T1-F2/export.csv',
        mimetype: 'text/csv',
        size: 64,
      },
    ])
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

  it('keeps a direct message in the DM when the board turns the channel off', async () => {
    updateBoard('tech', {
      settings: {
        inputs: {
          slackChannelId: 'C0000000001',
          slackDirectMessages: true,
          slackDirectMessagesInChannel: false,
        },
      } as never,
    })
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

  it('opens a direct message in the board channel and tells the person where it went', async () => {
    const { handlers, posts, uploads } = setup()
    const event = {
      ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'Report is empty\nSince Monday',
      files: [
        { name: 'shot.png', url_private: 'https://files.slack.com/files-pri/T1-F1/shot.png', size: 10 },
      ],
    }
    await handlers.onMessage(event)
    await handlers.onMessage(event)

    expect(findRequestBySlackThread('D0000000001', '200.1')).toBeUndefined()
    const request = findRequestBySlackThread('C0000000001', '9000.1')
    expect(request?.id).toBe('REQ-1')
    expect(request?.slack?.source).toBe('dm')
    expect(request?.requesterId).toBe('slack:U0000000001')
    expect(request?.title).toBe('Report is empty')
    expect(request?.description).toContain('<https://files.example.com/channel/shot.png|shot.png>')
    expect(getRequest('REQ-2')).toBeUndefined()

    expect(posts[0]?.channel).toBe('C0000000001')
    expect(posts[0]?.threadTs).toBeUndefined()
    expect(posts[0]?.text).toBe(
      ':inbox_tray: Request from <@U0000000001>:\n> Report is empty\n> Since Monday',
    )
    expect(uploads[0]).toMatchObject({ channel: 'C0000000001', threadTs: '9000.1' })
    expect(uploads[0]?.files.map((file) => file.name)).toEqual(['shot.png'])
    expect(posts[1]).toMatchObject({ channel: 'C0000000001', threadTs: '9000.1' })
    expect(posts[1]?.text).toContain('https://propolis.example.com/r/REQ-1')
    expect(posts[2]).toMatchObject({ channel: 'D0000000001', threadTs: '200.1' })
    expect(posts[2]?.text).toContain('<#C0000000001>')
    expect(posts[2]?.text).toContain('https://slack.example.com/archives/C0000000001/p90001')
    expect(posts).toHaveLength(3)
  })

  it('carries a reply in the direct message thread to the channel thread', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({
      ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'Need help',
    })
    posts.length = 0
    await handlers.onMessage({
      ts: '200.2',
      thread_ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'One more detail',
    })
    await flush()
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => [activity.data.text, activity.voice])).toEqual([
      ['One more detail', 'requester'],
    ])
    expect(posts[0]).toMatchObject({ channel: 'C0000000001', threadTs: '9000.1', text: 'One more detail' })
    expect(messages[0]?.slackTs).toBe('9000.4')
  })

  it('keeps the request in the DM when the channel post fails', async () => {
    const { api, posts } = fakeApi()
    const failing: SlackApi = {
      ...api,
      async postMessage(input) {
        if (input.channel === 'C0000000001') throw new Error('not_in_channel')
        return api.postMessage(input)
      },
    }
    const handlers = createHandlers({
      api: failing,
      baseUrl: 'https://propolis.example.com',
      botUserId: 'U0000000099',
      messages: messagesFor('en'),
    })
    await handlers.onMessage({
      ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'Need help',
    })
    expect(findRequestBySlackThread('D0000000001', '200.1')?.id).toBe('REQ-1')
    expect(posts.at(-1)).toMatchObject({ channel: 'D0000000001', threadTs: '200.1' })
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

  it('posts agent answers as Slack markdown, and people messages as plain text', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    addMessage({
      requestId: 'REQ-1',
      text: '**Done** for @Ana\n\n| a | b |\n| - | - |\n| 1 | 2 |',
      voice: 'agent',
      origin: 'agent',
      attachments: [{ name: 'report.csv', url: 'https://files.slack.com/files-pri/T1-F9/report.csv' }],
    })
    await flush()
    expect(posts[0]?.markdown).toContain('**Done**')
    expect(posts[0]?.markdown).toContain('| 1 | 2 |')
    expect(posts[0]?.markdown).toContain('[report.csv](https://files.slack.com/files-pri/T1-F9/report.csv)')
    addMessage({ requestId: 'REQ-1', text: 'x'.repeat(13_000), voice: 'agent', origin: 'agent' })
    await flush()
    expect(posts[1]?.markdown).toBeUndefined()
    addMessage({
      requestId: 'REQ-1',
      text: '**not markdown**',
      voice: 'team',
      actorId: 'slack:U0000000003',
      origin: 'board',
    })
    await flush()
    expect(posts[2]?.markdown).toBeUndefined()
  })

  it('tags a person the agent names by the real name while Slack knows them by a nickname', async () => {
    const { handlers, posts } = setup()
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'Rocha' })
    setSlackDirectory({
      channels: async () => [],
      members: async () => [],
      knownMembers: () => [{ slackUserId: 'U0000000004', name: 'Rocha', realName: 'Davi Rocha' }],
      resolve: async () => [],
      sweep: async () => 0,
    })
    try {
      await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
      posts.length = 0
      addMessage({
        requestId: 'REQ-1',
        text: '@Davi Rocha, this one is yours',
        voice: 'agent',
        origin: 'agent',
      })
      await flush()
      expect(posts[0]?.markdown).toBe('<@U0000000004>, this one is yours')
    } finally {
      setSlackDirectory(undefined)
    }
  })

  it('confirms in the channel thread with the board agent name and icon when the agent is on', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        agent: {
          enabled: true,
          name: 'Support agent',
          endpoint: 'https://agents.example.com/messages',
          slackUsername: 'Support agent',
          slackIconUrl: 'https://example.com/agent.png',
        },
      } as never,
    })
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    await flush()
    expect(posts[0]).toMatchObject({
      threadTs: '100.1',
      username: 'Support agent',
      iconUrl: 'https://example.com/agent.png',
    })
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
    createBoard({ id: 'ops', name: 'Ops', prefix: 'OPS-', settings: { inputs: {} } as never })
    createRequest({ boardId: 'ops', title: 'Board only', requesterId: 'slack:U1' })
    addMessage({ requestId: 'OPS-1', text: 'No thread', voice: 'team', origin: 'board' })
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
      bot_id: 'B0000000001',
      text: 'Reply',
    })
    await flush()
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => activity.data.text)).toEqual(['From slack', 'Reply'])
  })

  it('keeps a thread reply that an app sends as a person, and still ignores bots', async () => {
    const { api } = fakeApi()
    const fetchProfile = vi.spyOn(api, 'fetchProfile')
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com/',
      botUserId: 'U0000000099',
      messages: messagesFor('en'),
    })
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    const reply = { thread_ts: '100.1', channel: 'C0000000001', bot_id: 'B0000000007' }
    await handlers.onMessage({ ...reply, ts: '100.2', user: 'U0000000002', text: 'It is done' })
    await handlers.onMessage({ ...reply, ts: '100.3', user: 'U0000000005', text: 'Automatic note' })
    await handlers.onMessage({ ...reply, ts: '100.4', user: 'U0000000005', text: 'Automatic note' })
    await handlers.onMessage({
      ...reply,
      ts: '100.5',
      user: 'U0000000002',
      subtype: 'bot_message',
      text: 'Webhook',
    })
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => [activity.actorId, activity.voice, activity.data.text])).toEqual([
      ['slack:U0000000002', 'team', 'It is done'],
    ])
    expect(fetchProfile.mock.calls.filter(([userId]) => userId === 'U0000000005')).toHaveLength(1)
  })

  it('ignores an app reply while Slack does not say who the author is, and asks again on the next one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api } = fakeApi()
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com/',
      messages: messagesFor('en'),
    })
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    vi.spyOn(api, 'fetchProfile').mockRejectedValueOnce(new Error('ratelimited'))
    const reply = { thread_ts: '100.1', channel: 'C0000000001', user: 'U0000000002', bot_id: 'B0000000007' }
    await handlers.onMessage({ ...reply, ts: '100.2', text: 'First' })
    await handlers.onMessage({ ...reply, ts: '100.3', text: 'Second' })
    const messages = listActivities('REQ-1').filter((activity) => activity.kind === 'message')
    expect(messages.map((activity) => activity.data.text)).toEqual(['Second'])
    vi.mocked(console.error).mockRestore()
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

  it('posts nothing of its own on a board without Slack notices, and still mirrors the agent', async () => {
    updateBoard('tech', {
      settings: { inputs: { slackChannelId: 'C0000000001' }, rules: { slackNotices: false } } as never,
    })
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    createRequest({ boardId: 'tech', title: 'From the board', requesterId: 'slack:U1' })
    await flush()
    expect(getRequest('REQ-1')?.slack?.threadTs).toBe('100.1')
    expect(posts).toHaveLength(0)
    addMessage({ requestId: 'REQ-1', text: 'Here is the answer', voice: 'agent', origin: 'agent' })
    await flush()
    expect(posts.map((post) => post.text)).toEqual(['Here is the answer'])
    changeStage({ requestId: 'REQ-1', stage: 'done', resolution: 'resolved' })
    await flush()
    expect(posts).toHaveLength(1)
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

  it('sends an approval card only by direct message, with approve and decline buttons', async () => {
    const { handlers, posts } = setup()
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'Dora' })
    const sent = await handlers.notifier.sendApproval?.('slack:U0000000004', {
      requestId: 'REQ-7',
      approvalId: 'approval-1',
      title: 'Change *one* row',
      text: 'Sets <b> back',
      linkUrl: 'https://example.com/change/1',
      linkLabel: 'Change 1',
    })
    expect(sent).toBe(true)
    expect(posts).toHaveLength(1)
    expect(posts[0]?.channel).toBe('D-U0000000004')
    expect(posts[0]?.threadTs).toBeUndefined()
    const blocks = JSON.stringify(posts[0]?.blocks)
    expect(blocks).toContain('propolis_approval_approve')
    expect(blocks).toContain('propolis_approval_decline')
    expect(blocks).toContain('Sets &lt;b&gt; back')
    expect(blocks).toContain('<https://example.com/change/1|Change 1>')
    expect(blocks).toContain('/r/REQ-7')
    expect(
      await handlers.notifier.sendApproval?.('slack:U0000000099', {
        requestId: 'REQ-7',
        approvalId: 'approval-2',
        title: 't',
        text: 'x',
      }),
    ).toBe(false)
  })

  it('posts the approval card in the request thread, naming the approver, when the board asks for it', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        rules: { approvalsInThread: true },
      } as never,
    })
    const { handlers, posts } = setup()
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'Dora' })
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    posts.length = 0
    const sent = await handlers.notifier.sendApproval?.('slack:U0000000004', {
      requestId: 'REQ-1',
      approvalId: 'approval-1',
      title: 'Change one row',
      text: 'Sets the price back',
    })
    expect(sent).toBe(true)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ channel: 'C0000000001', threadTs: '100.1' })
    expect(posts[0]?.text).toContain('<@U0000000004>, only you can approve or decline this.')
    const blocks = JSON.stringify(posts[0]?.blocks)
    expect(blocks).toContain('REQ-1 needs an approval')
    expect(blocks).toContain('<@U0000000004>, only you can approve or decline this.')
    expect(blocks).toContain('\\"inThread\\":true')
    expect(blocks).toContain('propolis_approval_approve')
  })

  it('keeps the approval card in a direct message when the request has no thread', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        rules: { approvalsInThread: true, slackNotices: false },
      } as never,
    })
    const { handlers, posts } = setup()
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'Dora' })
    createRequest({ boardId: 'tech', title: 'From the board', requesterId: 'slack:U1' })
    await flush()
    expect(getRequest('REQ-1')?.slack).toBeUndefined()
    await handlers.notifier.sendApproval?.('slack:U0000000004', {
      requestId: 'REQ-1',
      approvalId: 'approval-1',
      title: 't',
      text: 'x',
    })
    expect(posts).toHaveLength(1)
    expect(posts[0]?.channel).toBe('D-U0000000004')
    expect(posts[0]?.text).not.toContain('<@U0000000004>')
  })

  it('posts a card in the board channel for a request born on the board and binds it as the thread', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        types: [{ key: 'bug', label: 'Bug', color: '#f00' }],
        fields: [
          {
            key: 'severity',
            label: 'Severity',
            kind: 'select',
            options: [{ value: 'high', label: 'High impact' }],
          },
          { key: 'area', label: 'Area', kind: 'text' },
          { key: 'owner', label: 'Point person', kind: 'person' },
        ],
      } as never,
    })
    upsertSlackPerson({ slackUserId: 'U0000000007', name: 'Gina' })
    upsertSlackPerson({ slackUserId: 'U0000000008', name: 'Hugo' })
    const { handlers, posts } = setup()
    createRequest({
      boardId: 'tech',
      title: 'Export <button> fails',
      description: 'Clicking export shows a blank page',
      type: 'bug',
      fields: { severity: 'high', area: 'Reports & exports', owner: 'slack:U0000000008' },
      requesterId: 'slack:U0000000007',
      origin: 'board',
    })
    await flush()
    expect(posts).toHaveLength(1)
    const card = posts[0]
    expect(card?.channel).toBe('C0000000001')
    expect(card?.threadTs).toBeUndefined()
    expect(card?.text).toBe('REQ-1 · Export &lt;button&gt; fails')
    const blocks = JSON.stringify(card?.blocks)
    expect(blocks).toContain('"type":"header"')
    expect(blocks).toContain('REQ-1 · Export <button> fails')
    expect(blocks).toContain('*Requested by*\\n<@U0000000007>')
    expect(blocks).toContain('*Type*\\nBug')
    expect(blocks).toContain('*Severity*\\nHigh impact')
    expect(blocks).toContain('*Area*\\nReports &amp; exports')
    expect(blocks).toContain('*Point person*\\n<@U0000000008>')
    expect(blocks).toContain('Clicking export shows a blank page')
    expect(blocks).toContain('"url":"https://propolis.example.com/r/REQ-1"')
    expect(blocks).toContain('Open in Propolis')
    expect(blocks).toContain('Reply in this thread to comment on the request.')
    expect(getRequest('REQ-1')?.slack).toEqual({
      channel: 'C0000000001',
      threadTs: '9000.1',
      source: 'board',
    })

    addMessage({ requestId: 'REQ-1', text: 'Looking now', voice: 'team', origin: 'board' })
    await flush()
    expect(posts[1]).toMatchObject({ channel: 'C0000000001', threadTs: '9000.1', text: 'Looking now' })

    await handlers.onMessage({
      ts: '9000.5',
      thread_ts: '9000.1',
      channel: 'C0000000001',
      user: 'U0000000007',
      text: 'Thanks!',
    })
    const texts = listActivities('REQ-1')
      .filter((activity) => activity.kind === 'message')
      .map((activity) => activity.data.text)
    expect(texts).toEqual(['Looking now', 'Thanks!'])
  })

  it('mirrors an answer written before the card lands into the new thread', async () => {
    const { posts } = setup()
    const request = createRequest({ boardId: 'tech', title: 'Fast answer', requesterId: 'slack:U1' })
    addMessage({ requestId: request.id, text: 'Already on it', voice: 'agent', origin: 'agent' })
    await flush()
    expect(posts.map((post) => post.threadTs)).toEqual([undefined, '9000.1'])
    expect(posts[1]?.text).toBe('Already on it')
  })

  it('does not post a second card for channel-born or DM-born requests', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({ ts: '100.1', channel: 'C0000000001', user: 'U0000000001', text: 'Help' })
    await handlers.onMessage({
      ts: '200.1',
      channel: 'D0000000001',
      channel_type: 'im',
      user: 'U0000000001',
      text: 'Help by DM',
    })
    await flush()
    expect(posts.some((post) => post.blocks)).toBe(false)
  })

  it('uses the board agent identity for the card', async () => {
    updateBoard('tech', {
      settings: {
        inputs: { slackChannelId: 'C0000000001' },
        agent: {
          enabled: true,
          name: 'Product agent',
          endpoint: 'https://agent.example.com',
          slackUsername: 'Product agent',
          slackIconUrl: 'https://example.com/agent.png',
        },
      } as never,
    })
    const { posts } = setup()
    createRequest({ boardId: 'tech', title: 'Card identity', requesterId: 'slack:U1' })
    await flush()
    expect(posts[0]).toMatchObject({ username: 'Product agent', iconUrl: 'https://example.com/agent.png' })
  })

  it('copies the request images to the thread and then shows them in the card, retrying while Slack processes them', async () => {
    const images = [
      {
        name: 'screen.png',
        url: 'https://files.slack.com/files-pri/T1-F1/screen.png',
        mimetype: 'image/png',
      },
      {
        name: 'notes.pdf',
        url: 'https://files.slack.com/files-pri/T1-F2/notes.pdf',
        mimetype: 'application/pdf',
      },
    ]
    const fake = fakeApi()
    const updates: (PostInput & { ts: string })[] = []
    let attempts = 0
    const handlers = createHandlers({
      api: {
        ...fake.api,
        async uploadFiles(input) {
          fake.uploads.push(input)
          return input.files.map((file, index) => ({
            name: file.name,
            url: `https://files.slack.com/files-pri/T1-F9${index}/${file.name}`,
            mimetype: 'image/png',
          }))
        },
        async updateMessage(input) {
          attempts += 1
          if (attempts === 1) throw new Error('invalid_blocks')
          updates.push(input)
        },
      },
      baseUrl: 'https://propolis.example.com',
      messages: messagesFor('en'),
      cardImageWaits: [0, 0, 0],
    })
    onRequestEvent(handlers.onRequestEvent)
    createRequest({ boardId: 'tech', title: 'With image', requesterId: 'slack:U1', attachments: images })
    await vi.waitFor(() => expect(updates).toHaveLength(1))
    expect(fake.posts).toHaveLength(1)
    expect(JSON.stringify(fake.posts[0]?.blocks)).not.toContain('"type":"image"')
    expect(fake.uploads[0]).toMatchObject({ channel: 'C0000000001', threadTs: '9000.1' })
    expect(fake.uploads[0]?.files.map((file) => file.name)).toEqual(['screen.png'])
    expect(attempts).toBe(2)
    expect(updates[0]).toMatchObject({ channel: 'C0000000001', ts: '9000.1' })
    const blocks = (updates[0]?.blocks ?? []) as { type: string; slack_file?: { url: string } }[]
    expect(blocks.filter((block) => block.type === 'image')).toEqual([
      expect.objectContaining({ slack_file: { url: 'https://files.slack.com/files-pri/T1-F90/screen.png' } }),
    ])
    expect(blocks.at(-1)?.type).toBe('context')
    expect(getRequest('REQ-1')?.slack?.threadTs).toBe('9000.1')
  })

  describe('replies that carry only a file', () => {
    const FILE_URL = 'https://files.slack.com/files-pri/T1-F9/screen.mp4'
    const partial = {
      id: 'F9',
      name: 'Screen Recording.mp4',
      mimetype: 'video/mp4',
      file_access: 'check_file_info',
    }

    function fileSetup(fileInfo: SlackApi['fileInfo']) {
      const { api } = fakeApi()
      const lookups: string[] = []
      api.fileInfo = async (fileId, token) => {
        lookups.push(fileId)
        return fileInfo?.(fileId, token)
      }
      const handlers = createHandlers({
        api,
        baseUrl: 'https://propolis.example.com/',
        botUserId: 'U0000000099',
        messages: messagesFor('en'),
        fileInfoWaits: [0, 0],
      })
      return { handlers, lookups }
    }

    async function openThread(handlers: ReturnType<typeof createHandlers>) {
      await handlers.onMessage({
        ts: '100.1',
        channel: 'C0000000001',
        user: 'U0000000001',
        text: 'The report page is blank',
      })
    }

    function lastMessage() {
      return listActivities('REQ-1')
        .filter((activity) => activity.kind === 'message')
        .at(-1)
    }

    it('keeps the file of a reply that has no text', async () => {
      const { handlers, lookups } = fileSetup(undefined)
      await openThread(handlers)
      await handlers.onMessage({
        ts: '100.2',
        thread_ts: '100.1',
        subtype: 'file_share',
        channel: 'C0000000001',
        user: 'U0000000001',
        text: '',
        files: [
          {
            id: 'F9',
            name: 'Screen Recording.mp4',
            url_private: FILE_URL,
            mimetype: 'video/mp4',
            size: 20_745_063,
          },
        ],
      })
      expect(lookups).toEqual([])
      expect(lastMessage()?.data).toEqual({
        text: '',
        attachments: [
          { name: 'Screen Recording.mp4', url: FILE_URL, mimetype: 'video/mp4', size: 20_745_063 },
        ],
      })
    })

    it('resolves a partial file object with the Slack file lookup', async () => {
      const { handlers, lookups } = fileSetup(async () => ({
        id: 'F9',
        name: 'Screen Recording.mp4',
        url_private: FILE_URL,
        mimetype: 'video/mp4',
        size: 20_745_063,
      }))
      await openThread(handlers)
      await handlers.onMessage({
        ts: '100.2',
        thread_ts: '100.1',
        subtype: 'file_share',
        channel: 'C0000000001',
        user: 'U0000000001',
        files: [partial],
      })
      expect(lookups).toEqual(['F9'])
      expect(lastMessage()?.data).toEqual({
        text: '',
        attachments: [
          { name: 'Screen Recording.mp4', url: FILE_URL, mimetype: 'video/mp4', size: 20_745_063 },
        ],
      })
    })

    it('tries the lookup again while Slack is still processing the file', async () => {
      let calls = 0
      const { handlers, lookups } = fileSetup(async () => {
        calls += 1
        return calls < 3 ? { id: 'F9' } : { id: 'F9', url_private: FILE_URL, size: 5 }
      })
      await openThread(handlers)
      await handlers.onMessage({
        ts: '100.2',
        thread_ts: '100.1',
        channel: 'C0000000001',
        user: 'U0000000001',
        files: [partial],
      })
      expect(lookups).toHaveLength(3)
      expect(lastMessage()?.data.attachments).toEqual([
        { name: 'Screen Recording.mp4', url: FILE_URL, mimetype: 'video/mp4', size: 5 },
      ])
    })

    it('records the file as unreadable when Slack never gives an address', async () => {
      const { handlers, lookups } = fileSetup(async () => {
        throw new Error('file_not_found')
      })
      await openThread(handlers)
      await handlers.onMessage({
        ts: '100.2',
        thread_ts: '100.1',
        channel: 'C0000000001',
        user: 'U0000000001',
        files: [{ ...partial, size: 20_745_063 }],
      })
      expect(lookups).toHaveLength(3)
      expect(lastMessage()?.data).toEqual({
        text: '',
        attachments: [],
        unreadableFiles: [
          {
            name: 'Screen Recording.mp4',
            mimetype: 'video/mp4',
            size: 20_745_063,
            reason: 'Slack showed the file but gave no download address for it (check_file_info).',
          },
        ],
      })
    })

    it('puts an unreadable file in the description of a new request', async () => {
      const { handlers } = fileSetup(async () => undefined)
      await handlers.onMessage({
        ts: '100.1',
        channel: 'C0000000001',
        user: 'U0000000001',
        files: [{ ...partial, size: 20_745_063 }],
      })
      expect(getRequest('REQ-1')?.description).toBe(
        'Screen Recording.mp4 (video/mp4, 19.8 MB): Slack did not give the file to Propolis',
      )
    })
  })

  it('uses Portuguese strings for LOCALE=pt-BR', () => {
    expect(messagesFor('pt-BR').requestCreated('REQ-1', 'https://x')).toContain('Pedido REQ-1 criado')
    expect(messagesFor(undefined).requestCreated('REQ-1', 'https://x')).toContain('Request REQ-1 created')
  })
})
