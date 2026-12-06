import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { openDatabase, setDatabase } from '../db/database.js'
import { issueApiToken } from '../domain/api-tokens.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { getPerson } from '../domain/people.js'
import { findRequestBySlackThread, getRequest, listRequests } from '../domain/requests.js'
import type { BoardSettings } from '../domain/types.js'
import { type Notifier, setNotifier } from '../notify.js'
import { createApp } from '../server/app.js'

const TOKEN_ENV = 'INTAKE_TEST_TOKEN'
const SECRET = 'intake-secret-for-tests'

const settings: BoardSettings = {
  ...defaultSettings(),
  inputs: { slackChannelId: 'C0000000001' },
  fields: [
    {
      key: 'product',
      label: 'Product',
      kind: 'select',
      options: [
        { value: 'web', label: 'Web app' },
        { value: 'mobile', label: 'Mobile app' },
      ],
    },
    { key: 'customer', label: 'Customer', kind: 'text' },
  ],
  intakes: [
    {
      key: 'support',
      name: 'Support desk',
      tokenEnv: TOKEN_ENV,
      path: '/legacy/requests',
      reference: 'ticket',
      title: 'problem',
      note: 'Opened by the support desk from a customer ticket.',
      required: ['product'],
      fields: { product: 'product', customer: 'customer' },
      labels: { problem: 'Problem', product: 'Product', customer: 'Customer', ticket: 'Ticket' },
    },
  ],
}

interface Post {
  channel: string
  text: string
  threadTs?: string
  boardId?: string
}

function fakeNotifier(options: { fail?: boolean } = {}) {
  const posts: Post[] = []
  let counter = 0
  const notifier: Notifier = {
    async sendDirectMessage() {},
    async postToRequestThread() {},
    async postToChannel({ channel, text, threadTs, boardId }) {
      if (options.fail) throw new Error('not_in_channel')
      posts.push({ channel, text, threadTs, boardId })
      counter += 1
      return `7000.${counter}`
    },
    async threadLink() {
      return undefined
    },
  }
  return { notifier, posts }
}

const app = () => createApp({ ...loadConfig(), baseUrl: 'https://board.example.com/' })

function post(path: string, body: unknown, token: string | null = SECRET) {
  return app().request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
}

const valid = {
  problem: 'Export button does nothing\nTried two browsers',
  product: 'web app',
  customer: 'Escola Exemplo',
  attachments: ['https://files.example.com/a.png', 'https://files.example.com/b.png'],
  ticket: '48213',
}

describe('intake', () => {
  let posts: Post[]

  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    process.env[TOKEN_ENV] = SECRET
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-', settings })
    const fake = fakeNotifier()
    posts = fake.posts
    setNotifier(fake.notifier)
  })

  afterEach(() => {
    delete process.env[TOKEN_ENV]
  })

  it('opens a request in the board channel, maps fields and answers with the thread', async () => {
    const response = await post('/api/intake/tech/support', valid)
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({
      created: true,
      id: 'REQ-1',
      url: 'https://board.example.com/r/REQ-1',
      channel: 'C0000000001',
      ts: '7000.1',
    })
    const request = getRequest('REQ-1')
    expect(request?.title).toBe('Export button does nothing')
    expect(request?.fields).toEqual({ product: 'web', customer: 'Escola Exemplo' })
    expect(request?.description).toContain('Opened by the support desk')
    expect(request?.description).toContain('Product: Web app')
    expect(request?.description).toContain(
      'attachments: https://files.example.com/a.png, https://files.example.com/b.png',
    )
    expect(request?.slack).toEqual({ channel: 'C0000000001', threadTs: '7000.1', source: 'board' })
    expect(getPerson(request?.requesterId as string)?.name).toBe('Support desk')
    expect(posts[0]?.text).toContain(':memo: Request opened by *Support desk*')
    expect(posts[0]?.text).toContain('*Ticket:* 48213')
    expect(posts[0]?.boardId).toBe('tech')
    expect(posts[1]).toMatchObject({ channel: 'C0000000001', threadTs: '7000.1', boardId: 'tech' })
    expect(posts[1]?.text).toContain('https://board.example.com/r/REQ-1')
    expect(findRequestBySlackThread('C0000000001', '7000.1')?.id).toBe('REQ-1')
  })

  it('returns the same request for a repeated reference, also on the extra path', async () => {
    await post('/api/intake/tech/support', valid)
    const again = await post('/legacy/requests', { ...valid, problem: 'Something else' })
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ created: false, id: 'REQ-1', channel: 'C0000000001' })
    expect(listRequests({ boardId: 'tech' })).toHaveLength(1)
    expect(posts).toHaveLength(2)
  })

  it('opens each concurrent duplicate only once', async () => {
    const [first, second] = await Promise.all([
      post('/api/intake/tech/support', valid),
      post('/api/intake/tech/support', valid),
    ])
    expect([first.status, second.status].sort()).toEqual([200, 201])
    expect(listRequests({ boardId: 'tech' })).toHaveLength(1)
  })

  it('lists the fields that fail, with the body key', async () => {
    const response = await post('/api/intake/tech/support', {
      problem: '',
      product: 'desktop',
      customer: { name: 'x' },
      attachments: Array.from({ length: 21 }, (_, index) => `https://files.example.com/${index}.png`),
    })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string; fields: { field: string; error: string }[] }
    expect(body.error).toBe('invalid_body')
    expect(body.fields).toEqual(
      expect.arrayContaining([
        { field: 'problem', error: 'required' },
        { field: 'ticket', error: 'required' },
        { field: 'product', error: 'must be one of: web, mobile' },
        { field: 'customer', error: 'must be text or a list of text' },
        { field: 'attachments', error: 'must have at most 20 items' },
      ]),
    )
    expect(listRequests({ boardId: 'tech' })).toHaveLength(0)
    expect(posts).toHaveLength(0)
  })

  it('accepts the intake token or a token of the board, and nothing else', async () => {
    expect((await post('/api/intake/tech/support', valid, null)).status).toBe(401)
    expect((await post('/api/intake/tech/support', valid, 'wrong')).status).toBe(401)
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-' })
    const otherBoard = issueApiToken({ name: 'other', boardId: 'it' }).token
    expect((await post('/api/intake/tech/support', valid, otherBoard)).status).toBe(401)
    const sameBoard = issueApiToken({ name: 'crm', boardId: 'tech' }).token
    expect((await post('/api/intake/tech/support', valid, sameBoard)).status).toBe(201)
    delete process.env[TOKEN_ENV]
    expect((await post('/api/intake/tech/support', { ...valid, ticket: '2' })).status).toBe(401)
  })

  it('answers 404 for an unknown intake or path', async () => {
    expect((await post('/api/intake/tech/other', valid)).status).toBe(404)
    expect((await post('/api/intake/none/support', valid)).status).toBe(404)
    expect((await post('/legacy/other', valid)).status).toBe(404)
  })

  it('creates nothing when the channel post fails', async () => {
    setNotifier(fakeNotifier({ fail: true }).notifier)
    const response = await post('/api/intake/tech/support', valid)
    expect(response.status).toBe(502)
    expect(listRequests({ boardId: 'tech' })).toHaveLength(0)
    const retry = fakeNotifier()
    setNotifier(retry.notifier)
    expect((await post('/api/intake/tech/support', valid)).status).toBe(201)
  })

  it('escapes Slack control text from the caller', async () => {
    await post('/api/intake/tech/support', { ...valid, customer: '<!channel> & co' })
    expect(posts[0]?.text).toContain('*Customer:* &lt;!channel&gt; &amp; co')
  })
})
