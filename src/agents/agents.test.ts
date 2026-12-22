import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, getBoard, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import {
  addInternalNote,
  addMessage,
  createRequest,
  getRequest,
  listActivities,
  updateDetails,
} from '../domain/requests.js'
import type { BoardAgent, BoardSettings, RequestEvent } from '../domain/types.js'
import { replyToRequestTool } from '../mcp/tools.js'
import { notifier, setNotifier, type ThreadFile } from '../notify.js'
import { deliverEvent, responsesUrl, testAgentEndpoint } from './dispatcher.js'
import { agentWebhookRoutes, signAgentPayload, signStandardPayload } from './webhook.js'

const ENDPOINT = 'https://agent.example.com/messages'

function setup(): { requestId: string } {
  openTestDatabase()
  clearRequestEventListeners()
  process.env.PROPOLIS_AGENT_TEST_TOKEN = 'token-1'
  process.env.PROPOLIS_AGENT_TEST_SECRET = 'secret-1'
  createBoard({
    id: 'tech',
    name: 'Tech',
    prefix: 'REQ-',
    settings: {
      ...defaultSettings(),
      fields: [{ key: 'product', label: 'Product', kind: 'text' }],
      agent: {
        enabled: true,
        name: 'Helper',
        endpoint: ENDPOINT,
        tokenEnv: 'PROPOLIS_AGENT_TEST_TOKEN',
        secretEnv: 'PROPOLIS_AGENT_TEST_SECRET',
      },
    },
  })
  const request = createRequest({
    boardId: 'tech',
    title: 'Export is empty',
    description: 'The CSV has no rows',
    fields: { product: 'web' },
    requesterId: 'slack:U1',
  })
  return { requestId: request.id }
}

function eventFor(requestId: string, name: RequestEvent['name'], activityId = 0): RequestEvent {
  const request = {
    id: requestId,
    boardId: 'tech',
    number: 1,
    title: 'Export is empty',
    summary: '',
    description: 'The CSV has no rows',
    stage: 'new',
    priority: 'medium',
    fields: { product: 'web' },
    requesterId: 'slack:U1',
    stageSince: '',
    createdAt: '',
    updatedAt: '',
  } as RequestEvent['request']
  return {
    name,
    request,
    activity: activityId
      ? {
          id: activityId,
          requestId,
          kind: 'message',
          at: '',
          voice: 'requester',
          origin: 'slack',
          data: { text: 'Any news?' },
        }
      : undefined,
  }
}

const noSleep = async () => {}

describe('agent dispatcher', () => {
  let requestId: string
  beforeEach(() => {
    requestId = setup().requestId
  })

  it('posts the briefing with auth and idempotency headers', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ messageId: 'm1', status: 'queued' }), { status: 202 }),
    )
    const record = await deliverEvent(eventFor(requestId, 'request.commented', 7), {
      fetchImpl,
      sleep: noSleep,
    })
    expect(record?.status).toBe('delivered')
    expect(record?.messageId).toBe('m1')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(ENDPOINT)
    const headers = init.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer token-1')
    expect(headers['idempotency-key']).toBe(`${requestId}:request.commented:7`)
    const body = JSON.parse(init.body as string)
    expect(body.threadKey).toBe(requestId)
    expect(body.metadata).toEqual({ requestId, event: 'request.commented' })
    expect(body.text).toContain('Any news?')
    expect(body.text).toContain('Product: web')
  })

  it('tells the agent when a person changes a field that wakes it, and only then', async () => {
    const person = upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Owner' })
    const board = getBoard('tech')
    updateBoard('tech', {
      settings: {
        ...(board?.settings as BoardSettings),
        fields: [
          { key: 'product', label: 'Product', kind: 'text' },
          {
            key: 'queue',
            label: 'Change queue',
            kind: 'select',
            wakesAgent: true,
            options: [
              { value: 'waiting', label: 'Waiting for approval' },
              { value: 'approved', label: 'Approved' },
            ],
          },
        ],
      },
    })
    const events: RequestEvent[] = []
    onRequestEvent((event) => {
      events.push(event)
    })
    updateDetails({ requestId, fields: { product: 'app' }, actorId: person.id })
    updateDetails({ requestId, fields: { queue: 'waiting' }, origin: 'api' })
    updateDetails({ requestId, fields: { queue: 'approved' }, actorId: person.id })
    updateDetails({ requestId, fields: { queue: 'approved' }, actorId: person.id })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(new Set(events.map((event) => event.name))).toEqual(new Set(['request.field_changed']))

    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    for (const event of events) await deliverEvent(event, { fetchImpl, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const text = JSON.parse(init.body as string).text as string
    expect(text).toContain('Field change: Change queue: Waiting for approval -> Approved')
    expect(text).toContain('Changed by: Owner (slack:U0000000010)')
  })

  it('delivers an approval decision with who decided and the subject', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Owner' })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const event: RequestEvent = {
      ...eventFor(requestId, 'request.approval_decided'),
      activity: {
        id: 12,
        requestId,
        kind: 'approval_decided',
        at: '',
        actorId: 'slack:U0000000010',
        voice: 'team',
        origin: 'slack',
        data: {
          approvalId: 'approval-1',
          decision: 'approved',
          title: 'Change one row',
          subject: { change: 1 },
        },
      },
    }
    const record = await deliverEvent(event, { fetchImpl, sleep: noSleep })
    expect(record?.status).toBe('delivered')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.metadata).toEqual({ requestId, event: 'request.approval_decided' })
    expect(body.text).toContain('Event: request.approval_decided (an approval was decided)')
    expect(body.text).toContain('Approval approval-1: Change one row')
    expect(body.text).toContain('Decision: approved by Owner')
    expect(body.text).toContain('Subject: {"change":1}')
  })

  it('delivers the result of confirmed changes with each call', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Ana' })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const event: RequestEvent = {
      ...eventFor(requestId, 'request.writes_settled'),
      activity: {
        id: 13,
        requestId,
        kind: 'writes_settled',
        at: '',
        actorId: 'slack:U0000000010',
        origin: 'slack',
        data: {
          proposalId: 'proposal-1',
          label: 'Swap the book of the kit',
          status: 'failed',
          calls: [
            { method: 'PUT', path: '/oms/purchases/1/items', ok: true, status: 200, message: 'ok' },
            { method: 'DELETE', path: '/oms/skus/2', ok: false, status: 409, message: 'has stock' },
            { method: 'POST', path: '/oms/skus/3', ran: false },
            { method: 'POST', path: '/oms/skus/4', ran: 'unknown' },
          ],
        },
      },
    }
    const record = await deliverEvent(event, { fetchImpl, sleep: noSleep })
    expect(record?.status).toBe('delivered')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.text).toContain('Event: request.writes_settled (the changes you proposed ran)')
    expect(body.text).toContain('Changes proposal-1: Swap the book of the kit')
    expect(body.text).toContain('Result: failed, confirmed by Ana')
    expect(body.text).toContain('1. PUT /oms/purchases/1/items: done (HTTP 200) ok')
    expect(body.text).toContain('2. DELETE /oms/skus/2: failed (HTTP 409) has stock')
    expect(body.text).toContain('3. POST /oms/skus/3: not run')
    expect(body.text).toContain('4. POST /oms/skus/4: may have run before the stop')
  })

  it('does not wake the agent for a quiet person in a thread they did not open, and stops the turn', async () => {
    const settings = getBoard('tech')?.settings as BoardSettings
    updateBoard('tech', {
      settings: { ...settings, agent: { ...(settings.agent as BoardAgent), quietPeople: ['slack:U9'] } },
    })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const onQuiet = vi.fn()
    const quiet = eventFor(requestId, 'request.commented', 21)
    quiet.activity = {
      ...(quiet.activity as NonNullable<RequestEvent['activity']>),
      actorId: 'slack:U9',
      voice: 'team',
    }
    expect((await deliverEvent(quiet, { fetchImpl, onQuiet }))?.status).toBe('skipped')
    expect(onQuiet).toHaveBeenCalledWith(expect.objectContaining({ id: requestId }), 'slack:U9')
    expect(fetchImpl).not.toHaveBeenCalled()
    const ownThread = eventFor(requestId, 'request.commented', 22)
    ownThread.request = { ...ownThread.request, requesterId: 'slack:U9' }
    ownThread.activity = {
      ...(ownThread.activity as NonNullable<RequestEvent['activity']>),
      actorId: 'slack:U9',
    }
    expect((await deliverEvent(ownThread, { fetchImpl, sleep: noSleep }))?.status).toBe('delivered')
  })

  it('wakes the agent for a quiet person who mentions the board bot', async () => {
    const settings = getBoard('tech')?.settings as BoardSettings
    updateBoard('tech', {
      settings: { ...settings, agent: { ...(settings.agent as BoardAgent), quietPeople: ['slack:U9'] } },
    })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const onQuiet = vi.fn()
    const summoned = eventFor(requestId, 'request.commented', 23)
    const activity = summoned.activity as NonNullable<RequestEvent['activity']>
    summoned.activity = {
      ...activity,
      actorId: 'slack:U9',
      voice: 'team',
      data: { ...activity.data, summoned: true },
    }
    expect((await deliverEvent(summoned, { fetchImpl, onQuiet, sleep: noSleep }))?.status).toBe('delivered')
    expect(onQuiet).not.toHaveBeenCalled()
  })

  it('does not deliver the same event twice', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('retries server errors with backoff and gives up after five attempts', async () => {
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 503 }))
    const delays: number[] = []
    const record = await deliverEvent(eventFor(requestId, 'request.created'), {
      fetchImpl,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    expect(delays).toEqual([1000, 2000, 4000, 8000])
    expect(record?.status).toBe('failed')
    expect(record?.attempts).toBe(5)
  })

  it('recovers when a retry succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(new Response('{"messageId":"m2"}', { status: 202 }))
    const record = await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    expect(record?.status).toBe('delivered')
    expect(record?.attempts).toBe(2)
  })

  it('records paused and over-cap refusals without retrying', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"agent_paused"}', { status: 409 }))
    const record = await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    expect(record?.status).toBe('refused')
    expect(record?.lastError).toBe('agent_paused')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does not retry other client errors', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 400 }))
    const record = await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    expect(record?.status).toBe('failed')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('skips agent comments and api origin events', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const agentMessage = eventFor(requestId, 'request.commented', 3)
    agentMessage.activity = {
      ...(agentMessage.activity as NonNullable<RequestEvent['activity']>),
      voice: 'agent',
    }
    expect(await deliverEvent(agentMessage, { fetchImpl })).toBeUndefined()
    const apiChange = eventFor(requestId, 'request.status_changed', 4)
    apiChange.activity = { ...(apiChange.activity as NonNullable<RequestEvent['activity']>), origin: 'api' }
    expect(await deliverEvent(apiChange, { fetchImpl })).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('tests the endpoint with a single call', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"messageId":"t1"}', { status: 202 }))
    const result = await testAgentEndpoint('tech', { fetchImpl })
    expect(result).toEqual({ ok: true, status: 202, messageId: 't1', error: undefined })
  })

  it('fails at once, without the token leaving, when the endpoint is a private address', async () => {
    const board = getBoard('tech')
    if (!board?.settings.agent) throw new Error('board without agent')
    updateBoard('tech', {
      settings: {
        ...board.settings,
        agent: { ...board.settings.agent, endpoint: 'http://169.254.169.254/latest/meta-data' },
      },
    })
    const delays: number[] = []
    const record = await deliverEvent(eventFor(requestId, 'request.created'), {
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    expect(record?.status).toBe('failed')
    expect(record?.attempts).toBe(1)
    expect(record?.lastError).toMatch(/169\.254\.169\.254 is a private address/)
    expect(delays).toEqual([])
    expect(await testAgentEndpoint('tech')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/private address/),
    })
  })

  it('sends no token from a variable without the agent prefix', async () => {
    process.env.SESSION_SECRET_FOR_TEST = 'session-secret'
    const board = getBoard('tech')
    if (!board?.settings.agent) throw new Error('board without agent')
    updateBoard('tech', {
      settings: {
        ...board.settings,
        agent: { ...board.settings.agent, tokenEnv: 'SESSION_SECRET_FOR_TEST' },
      },
    })
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl, sleep: noSleep })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>).authorization).toBeUndefined()
    delete process.env.SESSION_SECRET_FOR_TEST
  })
})

describe('agent webhook', () => {
  let requestId: string
  beforeEach(() => {
    requestId = setup().requestId
    delete process.env.AGENT_SIGNATURE_HEADER_PREFIX
  })

  async function post(
    body: unknown,
    options: { secret?: string; ageSeconds?: number; prefix?: string; signaturePrefix?: string } = {},
  ) {
    const raw = JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000) - (options.ageSeconds ?? 0))
    const signature = `${options.signaturePrefix ?? ''}${signAgentPayload(options.secret ?? 'secret-1', timestamp, raw)}`
    const prefix = options.prefix ?? 'x-agent'
    const app = agentWebhookRoutes({} as never)
    return app.request('/tech', {
      method: 'POST',
      headers: { [`${prefix}-signature`]: signature, [`${prefix}-timestamp`]: timestamp },
      body: raw,
    })
  }

  it('stores a done answer as an agent message', async () => {
    const response = await post({
      event: 'answer.done',
      messageId: 'a1',
      text: 'Fixed it',
      metadata: { requestId },
    })
    expect(response.status).toBe(202)
    const messages = listActivities(requestId).filter((activity) => activity.kind === 'message')
    expect(messages).toHaveLength(1)
    expect(messages[0]?.voice).toBe('agent')
    expect(messages[0]?.origin).toBe('agent')
    expect(messages[0]?.data.text).toBe('Fixed it')
  })

  it('accepts a sha256= signature and the answer field', async () => {
    const response = await post(
      { event: 'answer.done', messageId: 'a7', answer: 'Done from answer', metadata: { requestId } },
      { signaturePrefix: 'sha256=' },
    )
    expect(response.status).toBe(202)
    const messages = listActivities(requestId).filter((activity) => activity.kind === 'message')
    expect(messages[0]?.data.text).toBe('Done from answer')
  })

  it('is idempotent on the message id', async () => {
    const body = { event: 'answer.done', messageId: 'a1', text: 'Fixed it', metadata: { requestId } }
    await post(body)
    const second = await post(body)
    expect(await second.json()).toEqual({ status: 'duplicate' })
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')).toHaveLength(1)
  })

  it('records a failed answer as an internal note', async () => {
    await post({ event: 'answer.failed', messageId: 'a2', text: 'timeout', metadata: { requestId } })
    const notes = listActivities(requestId).filter((activity) => activity.kind === 'internal_note')
    expect(notes).toHaveLength(1)
    expect(String(notes[0]?.data.text)).toContain('timeout')
  })

  it('accepts an empty done answer as the agent choosing not to answer', async () => {
    const response = await post({
      event: 'answer.done',
      messageId: 'a8',
      text: '  ',
      metadata: { requestId },
    })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'no_answer' })
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')).toHaveLength(0)
  })

  it('ignores answers without metadata', async () => {
    const response = await post({ event: 'answer.done', messageId: 'a3', text: 'Hi', metadata: null })
    expect(response.status).toBe(202)
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')).toHaveLength(0)
  })

  it('rejects a wrong signature, old timestamps and future timestamps', async () => {
    const body = { event: 'answer.done', messageId: 'a4', text: 'Hi', metadata: { requestId } }
    expect((await post(body, { secret: 'other' })).status).toBe(401)
    expect((await post(body, { ageSeconds: 301 })).status).toBe(401)
    expect((await post(body, { ageSeconds: -61 })).status).toBe(401)
    expect((await post(body, { ageSeconds: 299 })).status).toBe(202)
  })

  it('rejects requests without signature headers', async () => {
    const response = await agentWebhookRoutes({} as never).request('/tech', { method: 'POST', body: '{}' })
    expect(response.status).toBe(401)
  })

  it('accepts a configured header prefix and keeps the default', async () => {
    process.env.AGENT_SIGNATURE_HEADER_PREFIX = 'x-custom'
    const body = { event: 'answer.done', messageId: 'a5', text: 'Hi', metadata: { requestId } }
    expect((await post(body, { prefix: 'x-custom' })).status).toBe(202)
    expect((await post({ ...body, messageId: 'a6' }, { prefix: 'x-agent' })).status).toBe(202)
  })

  it('does not loop: agent answers never trigger deliveries', async () => {
    addMessage({ requestId, text: 'Hi', voice: 'agent', origin: 'agent' })
    addInternalNote(requestId, 'note')
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 202 }))
    const activity = listActivities(requestId).find((item) => item.kind === 'message')
    const event = eventFor(requestId, 'request.commented', activity?.id)
    event.activity = activity
    expect(await deliverEvent(event, { fetchImpl })).toBeUndefined()
  })
})

const RESPONSES_BASE = 'https://agents.example.com/v1'
const STANDARD_SECRET = `whsec_${Buffer.from('a-standard-secret-of-32-bytes-ok').toString('base64')}`

function useResponses(): void {
  const board = getBoard('tech')
  const agent = board?.settings.agent
  if (!board || !agent) throw new Error('expected the tech board')
  updateBoard('tech', {
    settings: { ...board.settings, agent: { ...agent, endpoint: RESPONSES_BASE, model: 'support' } },
  })
}

describe('agent dispatcher on the OpenAI Responses API', () => {
  let requestId: string
  beforeEach(() => {
    requestId = setup().requestId
    useResponses()
  })

  it('builds the responses address from a base URL or the full address', () => {
    expect(responsesUrl('https://agents.example.com/v1')).toBe('https://agents.example.com/v1/responses')
    expect(responsesUrl('https://agents.example.com/v1/')).toBe('https://agents.example.com/v1/responses')
    expect(responsesUrl('https://agents.example.com/v1/responses')).toBe(
      'https://agents.example.com/v1/responses',
    )
  })

  it('creates a background response in the conversation of the request', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'resp_1', object: 'response', status: 'queued' }), { status: 200 }),
    )
    const record = await deliverEvent(eventFor(requestId, 'request.commented', 7), {
      fetchImpl,
      sleep: noSleep,
    })
    expect(record).toMatchObject({
      status: 'delivered',
      messageId: 'resp_1',
      endpoint: `${RESPONSES_BASE}/responses`,
    })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${RESPONSES_BASE}/responses`)
    const headers = init.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer token-1')
    expect(headers['idempotency-key']).toBe(`${requestId}:request.commented:7`)
    const body = JSON.parse(init.body as string)
    expect(body).toMatchObject({
      model: 'support',
      background: true,
      conversation: requestId,
      metadata: { requestId, event: 'request.commented' },
    })
    expect(body.input).toContain('Any news?')
    expect(body.threadKey).toBeUndefined()
  })

  it('sends Slack images and files as input parts and links outside the board as addresses', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"resp_2"}', { status: 200 }))
    const download = vi.fn(async (url: string) =>
      new TextEncoder().encode(`bytes of ${url.split('/').pop()}`),
    )
    const request = createRequest({
      boardId: 'tech',
      title: 'Report page is blank',
      description: 'See the screenshot',
      requesterId: 'slack:U1',
      attachments: [
        {
          name: 'blank.png',
          url: 'https://files.slack.com/files-pri/T1-F1/blank.png',
          mimetype: 'image/png',
        },
        { name: 'contract.pdf', url: 'https://files.slack.com/files-pri/T1-F2/contract.pdf', size: 100 },
        {
          name: 'diagram',
          url: 'https://images.example.com/diagram.webp',
          mimetype: 'image/webp',
        },
        { name: 'export.csv', url: 'https://storage.example.com/export.csv', mimetype: 'text/csv' },
      ],
    })
    const event: RequestEvent = { name: 'request.created', request }
    const record = await deliverEvent(event, { fetchImpl, sleep: noSleep, download })
    expect(record?.status).toBe('delivered')
    expect(download).toHaveBeenCalledTimes(2)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.input).toHaveLength(1)
    expect(body.input[0]).toMatchObject({ type: 'message', role: 'user' })
    const [text, image, pdf, linkedImage, linkedFile] = body.input[0].content
    expect(text.type).toBe('input_text')
    expect(text.text).toContain('Attachments:\n- blank.png (image/png)\n- contract.pdf (application/pdf)')
    expect(image).toEqual({
      type: 'input_image',
      image_url: `data:image/png;base64,${Buffer.from('bytes of blank.png').toString('base64')}`,
      detail: 'auto',
    })
    expect(pdf).toEqual({
      type: 'input_file',
      filename: 'contract.pdf',
      file_data: `data:application/pdf;base64,${Buffer.from('bytes of contract.pdf').toString('base64')}`,
    })
    expect(linkedImage).toEqual({
      type: 'input_image',
      image_url: 'https://images.example.com/diagram.webp',
      detail: 'auto',
    })
    expect(linkedFile).toEqual({
      type: 'input_file',
      filename: 'export.csv',
      file_url: 'https://storage.example.com/export.csv',
    })
  })

  it('tells the agent which attachments could not be sent', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"resp_3"}', { status: 200 }))
    const download = vi.fn(async () => undefined)
    const activity = addMessage({
      requestId,
      text: 'Recording attached',
      voice: 'requester',
      origin: 'slack',
      attachments: [
        {
          name: 'screen.mov',
          url: 'https://files.slack.com/files-pri/T1-F3/screen.mov',
          mimetype: 'video/quicktime',
          size: 200 * 1024 * 1024,
        },
        { name: 'log.txt', url: 'https://files.slack.com/files-pri/T1-F4/log.txt', mimetype: 'text/plain' },
      ],
    })
    const event = eventFor(requestId, 'request.commented', activity?.id)
    event.activity = activity
    await deliverEvent(event, { fetchImpl, sleep: noSleep, download })
    expect(download).toHaveBeenCalledTimes(1)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(typeof body.input).toBe('string')
    expect(body.input).toContain('Attachments not sent to you:')
    expect(body.input).toContain('screen.mov (video/quicktime): 200 MB is more than can be sent to you.')
    expect(body.input).toContain('log.txt (text/plain): it could not be downloaded from Slack')
  })

  it('sends the video of a reply with no text and says the message has only files', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"resp_4"}', { status: 200 }))
    const video = new Uint8Array(20_745_063)
    const download = vi.fn(async () => video)
    const activity = addMessage({
      requestId,
      text: '',
      voice: 'requester',
      origin: 'slack',
      attachments: [
        {
          name: 'Screen Recording.mp4',
          url: 'https://files.slack.com/files-pri/T1-F9/screen.mp4',
          mimetype: 'video/mp4',
          size: video.byteLength,
        },
      ],
    })
    const event = eventFor(requestId, 'request.commented', activity?.id)
    event.activity = activity
    const record = await deliverEvent(event, { fetchImpl, sleep: noSleep, download })
    expect(record?.status).toBe('delivered')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    const [text, file] = body.input[0].content
    expect(text.text).toContain('(no text, only files)')
    expect(text.text).toContain('Attachments:\n- Screen Recording.mp4 (video/mp4)')
    expect(text.text).not.toContain('Attachments not sent to you:')
    expect(file).toMatchObject({ type: 'input_file', filename: 'Screen Recording.mp4' })
  })

  it('lists a file Slack showed but did not hand over, so the message is never bare', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"resp_5"}', { status: 200 }))
    const activity = addMessage({
      requestId,
      text: '',
      voice: 'requester',
      origin: 'slack',
      unreadableFiles: [
        {
          name: 'Screen Recording.mp4',
          mimetype: 'video/mp4',
          size: 20_745_063,
          reason: 'Slack showed the file but gave no download address for it.',
        },
      ],
    })
    const event = eventFor(requestId, 'request.commented', activity?.id)
    event.activity = activity
    await deliverEvent(event, { fetchImpl, sleep: noSleep })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.input).toContain('(no text, only files)')
    expect(body.input).toContain('Files shown in Slack that could not be read:')
    expect(body.input).toContain(
      '- Screen Recording.mp4 (video/mp4, 19.8 MB): Slack showed the file but gave no download address for it.',
    )
  })

  it('sends the message again without the files when the agent platform refuses them', async () => {
    const answers = [
      new Response('{"error":{"code":"file_too_large"}}', { status: 400 }),
      new Response('{"id":"resp_6"}', { status: 200 }),
    ]
    const fetchImpl = vi.fn(async () => answers.shift() as Response)
    const activity = addMessage({
      requestId,
      text: 'See the recording',
      voice: 'requester',
      origin: 'slack',
      attachments: [
        {
          name: 'screen.mp4',
          url: 'https://files.slack.com/files-pri/T1-F9/screen.mp4',
          mimetype: 'video/mp4',
          size: 100,
        },
        {
          name: 'huge.mov',
          url: 'https://files.slack.com/files-pri/T1-F8/huge.mov',
          mimetype: 'video/quicktime',
          size: 90 * 1024 * 1024,
        },
      ],
    })
    const event = eventFor(requestId, 'request.commented', activity?.id)
    event.activity = activity
    const record = await deliverEvent(event, {
      fetchImpl,
      sleep: noSleep,
      download: async () => new Uint8Array(100),
    })
    expect(record?.status).toBe('delivered')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [, first] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const [, second] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    expect(typeof JSON.parse(first.body as string).input).toBe('object')
    const retried = JSON.parse(second.body as string)
    expect(typeof retried.input).toBe('string')
    expect(retried.input).toContain('Attachments not sent to you:')
    expect(retried.input).toContain(
      'screen.mp4 (video/mp4): the agent platform refused the request with the files',
    )
    expect(retried.input).toContain('huge.mov (video/quicktime): 90 MB is more than can be sent to you.')
    expect(retried.input).not.toContain('huge.mov (video/quicktime): the agent platform refused')
  })

  it('records a paused agent and an agent out of quota without retrying', async () => {
    const paused = vi.fn(
      async () =>
        new Response('{"error":{"code":"agent_paused","type":"invalid_request_error"}}', { status: 409 }),
    )
    expect(
      await deliverEvent(eventFor(requestId, 'request.created'), { fetchImpl: paused, sleep: noSleep }),
    ).toMatchObject({
      status: 'refused',
      lastError: 'agent_paused',
    })
    const quota = vi.fn(
      async () =>
        new Response('{"error":{"code":"insufficient_quota","type":"insufficient_quota"}}', { status: 429 }),
    )
    const record = await deliverEvent(eventFor(requestId, 'request.commented', 9), {
      fetchImpl: quota,
      sleep: noSleep,
    })
    expect(record).toMatchObject({ status: 'refused', lastError: 'agent_over_cap' })
    expect(quota).toHaveBeenCalledTimes(1)
  })

  it('tests the endpoint with a background response', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"resp_test"}', { status: 200 }))
    expect(await testAgentEndpoint('tech', { fetchImpl })).toMatchObject({ ok: true, messageId: 'resp_test' })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'support', background: true })
  })
})

describe('agent shared by two boards', () => {
  let otherId: string

  function secondBoard(agent: Partial<BoardAgent>): void {
    createBoard({
      id: 'mail',
      name: 'Mail',
      prefix: 'MAIL-',
      settings: {
        ...defaultSettings(),
        access: { members: ['slack:U2'] },
        agent: {
          enabled: true,
          name: 'Helper',
          endpoint: ENDPOINT,
          tokenEnv: 'PROPOLIS_AGENT_TEST_TOKEN',
          secretEnv: 'PROPOLIS_AGENT_TEST_SECRET',
          ...agent,
        },
      },
    })
    otherId = createRequest({ boardId: 'mail', title: 'New prices', requesterId: 'slack:U2' }).id
  }

  async function answer(): Promise<unknown> {
    const raw = JSON.stringify({
      event: 'answer.done',
      messageId: 'a20',
      answer: 'Checked the prices',
      metadata: { requestId: otherId },
    })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await agentWebhookRoutes({} as never).request('/tech', {
      method: 'POST',
      headers: {
        'x-agent-signature': signAgentPayload('secret-1', timestamp, raw),
        'x-agent-timestamp': timestamp,
      },
      body: raw,
    })
    return response.json()
  }

  const kinds = () => listActivities(otherId).map((activity) => activity.kind)

  beforeEach(() => {
    setup()
  })

  it('takes the answer about a request of the other board, with the reply mode of that board', async () => {
    secondBoard({ replyMode: 'tool' })
    expect(await answer()).toEqual({ status: 'accepted' })
    expect(kinds()).toContain('internal_note')
    expect(kinds()).not.toContain('message')
  })

  it.each([
    ['another secret', { secretEnv: 'PROPOLIS_AGENT_OTHER_SECRET' }],
    ['another endpoint', { endpoint: 'https://other.example.com/messages' }],
    ['another model', { model: 'other' }],
    ['a paused agent', { enabled: false }],
  ])('ignores the answer when the other board has %s', async (_case, agent) => {
    secondBoard(agent)
    expect(await answer()).toEqual({ status: 'ignored' })
    expect(kinds()).toEqual(['created'])
  })
})

describe('agent webhook in Standard Webhooks format', () => {
  let requestId: string
  beforeEach(() => {
    requestId = setup().requestId
    useResponses()
    process.env.PROPOLIS_AGENT_TEST_SECRET = STANDARD_SECRET
  })

  function responseBody(overrides: Record<string, unknown> = {}) {
    return {
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Fixed the export.', annotations: [] }],
        },
      ],
      error: null,
      metadata: { requestId, event: 'request.created' },
      ...overrides,
    }
  }

  function agentApi(body: unknown = responseBody(), status = 200) {
    return vi.fn(async () => new Response(JSON.stringify(body), { status }))
  }

  function signedStandard(event: unknown): RequestInit {
    const raw = JSON.stringify(event)
    const timestamp = String(Math.floor(Date.now() / 1000))
    return {
      method: 'POST',
      headers: {
        'webhook-id': 'wh_1',
        'webhook-timestamp': timestamp,
        'webhook-signature': `v1,${signStandardPayload(STANDARD_SECRET, 'wh_1', timestamp, raw)}`,
      },
      body: raw,
    }
  }

  async function post(
    event: unknown,
    fetchImpl: typeof fetch,
    options: { secret?: string; ageSeconds?: number; signature?: (valid: string) => string } = {},
  ) {
    const raw = JSON.stringify(event)
    const id = 'wh_1'
    const timestamp = String(Math.floor(Date.now() / 1000) - (options.ageSeconds ?? 0))
    const valid = `v1,${signStandardPayload(options.secret ?? STANDARD_SECRET, id, timestamp, raw)}`
    return agentWebhookRoutes({} as never, { fetchImpl }).request('/tech', {
      method: 'POST',
      headers: {
        'webhook-id': id,
        'webhook-timestamp': timestamp,
        'webhook-signature': options.signature ? options.signature(valid) : valid,
      },
      body: raw,
    })
  }

  const completed = {
    id: 'evt_1',
    object: 'event',
    type: 'response.completed',
    created_at: 1,
    data: { id: 'resp_1' },
  }

  it('reads the finished response with the agent token and posts it as the agent', async () => {
    const fetchImpl = agentApi()
    const response = await post(completed, fetchImpl)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'accepted' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${RESPONSES_BASE}/responses/resp_1`)
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer token-1')
    const messages = listActivities(requestId).filter((activity) => activity.kind === 'message')
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      voice: 'agent',
      origin: 'agent',
      data: { text: 'Fixed the export.' },
    })

    const again = await post(completed, agentApi())
    expect(await again.json()).toEqual({ status: 'duplicate' })
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')).toHaveLength(1)
  })

  it('downloads the files the agent cites, uploads them to the thread and attaches them', async () => {
    const citation = (fileId: string, filename: string) => ({
      type: 'container_file_citation',
      container_id: 'resp_1',
      file_id: fileId,
      filename,
      start_index: 0,
      end_index: 0,
    })
    const body = responseBody({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: 'Here is the report.',
              annotations: [
                citation('file_a', 'report.csv'),
                citation('file_b', 'chart.png'),
                citation('file_a', 'report.csv'),
              ],
            },
          ],
        },
      ],
    })
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/files/file_a/content')) return new Response('school,books\nNorth,120\n')
      if (url.endsWith('/files/file_b/content')) return new Response('gone', { status: 404 })
      return new Response(JSON.stringify(body))
    })
    const uploads: { requestId: string; files: ThreadFile[] }[] = []
    const previous = notifier()
    setNotifier({
      ...previous,
      async uploadToRequestThread(id, files) {
        uploads.push({ requestId: id, files })
        return files.map((file) => ({ name: file.name, url: `https://files.example.com/${file.name}` }))
      },
    })
    let published: Promise<number> | undefined
    try {
      const response = await agentWebhookRoutes({} as never, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        onFilesPublished: (work) => {
          published = work
        },
      }).request('/tech', signedStandard(completed))
      expect(response.status).toBe(202)
      expect(await published).toBe(1)
    } finally {
      setNotifier(previous)
    }
    const fileCall = fetchImpl.mock.calls.find(([url]) =>
      url.endsWith('/files/file_a/content'),
    ) as unknown as [string, RequestInit]
    expect(fileCall[0]).toBe(`${RESPONSES_BASE}/responses/resp_1/files/file_a/content`)
    expect((fileCall[1].headers as Record<string, string>).authorization).toBe('Bearer token-1')
    expect(fileCall[1].redirect).toBe('error')
    expect(uploads).toHaveLength(1)
    expect(uploads[0]?.requestId).toBe(requestId)
    expect(uploads[0]?.files.map((file) => file.name)).toEqual(['report.csv'])
    expect(new TextDecoder().decode(uploads[0]?.files[0]?.data)).toBe('school,books\nNorth,120\n')
    const activities = listActivities(requestId)
    const message = activities.find((activity) => activity.kind === 'message')
    expect(message?.data.attachments).toEqual([
      { name: 'report.csv', url: 'https://files.example.com/report.csv' },
    ])
    const note = activities.find((activity) => activity.kind === 'internal_note')
    expect(note?.data.text).toContain('chart.png')
  })

  it('records a failed response as an internal note', async () => {
    const fetchImpl = agentApi(
      responseBody({
        id: 'resp_2',
        status: 'failed',
        output: [],
        error: { code: 'server_error', message: 'timeout' },
      }),
    )
    await post({ ...completed, type: 'response.failed', data: { id: 'resp_2' } }, fetchImpl)
    const notes = listActivities(requestId).filter((activity) => activity.kind === 'internal_note')
    expect(String(notes[0]?.data.text)).toContain('timeout')
  })

  it('accepts an empty answer as the agent staying silent, and ignores tests and unknown events', async () => {
    const silent = await post(completed, agentApi(responseBody({ output: [] })))
    expect(await silent.json()).toEqual({ status: 'no_answer' })
    const test = await post({ ...completed, type: 'webhook.test', data: {} }, agentApi())
    expect(await test.json()).toEqual({ status: 'ignored' })
    const elsewhere = await post(completed, agentApi(responseBody({ metadata: { requestId: 'OTHER-1' } })))
    expect(await elsewhere.json()).toEqual({ status: 'ignored' })
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')).toHaveLength(0)
  })

  it('asks for a retry when the response cannot be read', async () => {
    expect((await post(completed, agentApi({ error: 'boom' }, 500))).status).toBe(502)
    expect((await post(completed, agentApi(responseBody({ id: 'resp_other' })))).status).toBe(502)
  })

  it('checks the signature, the age and every signature in the header', async () => {
    expect(
      (await post(completed, agentApi(), { secret: `whsec_${Buffer.from('other').toString('base64')}` }))
        .status,
    ).toBe(401)
    expect((await post(completed, agentApi(), { ageSeconds: 301 })).status).toBe(401)
    expect((await post(completed, agentApi(), { ageSeconds: -61 })).status).toBe(401)
    expect((await post(completed, agentApi(), { signature: () => 'v1,bm90LWl0' })).status).toBe(401)
    expect((await post(completed, agentApi(), { signature: (valid) => `v1,bm90LWl0 ${valid}` })).status).toBe(
      202,
    )
  })

  it('still accepts the first format during the change', async () => {
    process.env.PROPOLIS_AGENT_TEST_SECRET = 'secret-1'
    const raw = JSON.stringify({
      event: 'answer.done',
      messageId: 'a9',
      answer: 'Old format',
      metadata: { requestId },
    })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await agentWebhookRoutes({} as never).request('/tech', {
      method: 'POST',
      headers: {
        'x-agent-signature': signAgentPayload('secret-1', timestamp, raw),
        'x-agent-timestamp': timestamp,
      },
      body: raw,
    })
    expect(response.status).toBe(202)
    expect(listActivities(requestId).filter((activity) => activity.kind === 'message')[0]?.data.text).toBe(
      'Old format',
    )
  })

  it('refuses a Standard Webhooks call for an agent without a model', async () => {
    const board = getBoard('tech')
    const agent = board?.settings.agent
    if (!board || !agent) throw new Error('expected the tech board')
    updateBoard('tech', { settings: { ...board.settings, agent: { ...agent, model: undefined } } })
    expect((await post(completed, agentApi())).status).toBe(409)
  })
})

describe('agent that replies by tool', () => {
  const dms: { personId: string; text: string }[] = []
  const uploads: { requestId: string; files: ThreadFile[] }[] = []
  let requestId: string
  let previous: ReturnType<typeof notifier>

  beforeEach(() => {
    requestId = setup().requestId
    useResponses()
    process.env.PROPOLIS_AGENT_TEST_SECRET = STANDARD_SECRET
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Caio Prado' })
    const board = getBoard('tech')
    const agent = board?.settings.agent
    if (!board || !agent) throw new Error('expected the tech board')
    updateBoard('tech', {
      settings: {
        ...board.settings,
        rotation: [{ personId: 'slack:U0000000002' }],
        agent: { ...agent, replyMode: 'tool' },
      },
    })
    dms.length = 0
    uploads.length = 0
    previous = notifier()
    setNotifier({
      ...previous,
      async sendDirectMessage(personId, text) {
        dms.push({ personId, text })
      },
      async threadLink() {
        return undefined
      },
      async uploadToRequestThread(id, files) {
        uploads.push({ requestId: id, files })
        return files.map((file) => ({ name: file.name, url: `https://files.example.com/${file.name}` }))
      },
    })
    return () => setNotifier(previous)
  })

  const citation = (fileId: string, filename: string) => ({
    type: 'container_file_citation',
    container_id: 'resp_1',
    file_id: fileId,
    filename,
    start_index: 0,
    end_index: 0,
  })

  function turn(text: string, overrides: Record<string, unknown> = {}, annotations: unknown[] = []) {
    return {
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      created_at: Math.floor(Date.now() / 1000) - 60,
      output: text
        ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations }] }]
        : [],
      error: null,
      metadata: { requestId, event: 'request.commented' },
      ...overrides,
    }
  }

  async function finish(body: unknown, type = 'response.completed') {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/content')) return new Response('school,books\nNorth,120\n')
      return new Response(JSON.stringify(body))
    })
    const event = { id: 'evt_1', object: 'event', type, created_at: 1, data: { id: 'resp_1' } }
    const raw = JSON.stringify(event)
    const timestamp = String(Math.floor(Date.now() / 1000))
    let published: Promise<number> | undefined
    const response = await agentWebhookRoutes({ baseUrl: 'https://board.example.com/' } as never, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onFilesPublished: (work) => {
        published = work
      },
    }).request('/tech', {
      method: 'POST',
      headers: {
        'webhook-id': 'wh_1',
        'webhook-timestamp': timestamp,
        'webhook-signature': `v1,${signStandardPayload(STANDARD_SECRET, 'wh_1', timestamp, raw)}`,
      },
      body: raw,
    })
    await published
    return response
  }

  const messages = () => listActivities(requestId).filter((activity) => activity.kind === 'message')
  const notes = () => listActivities(requestId).filter((activity) => activity.kind === 'internal_note')

  it('keeps the final answer as a team note by the agent and posts nothing', async () => {
    const response = await finish(turn('(no answer: the message thanks the team and asks nothing)'))
    expect(response.status).toBe(202)
    expect(messages()).toHaveLength(0)
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({
      origin: 'agent',
      data: { text: '(no answer: the message thanks the team and asks nothing)' },
    })
    expect(dms).toHaveLength(0)
    expect(getRequest(requestId)?.ownerId).toBeUndefined()
  })

  it('treats a turn without a reply and without text as silence, with no failure notice', async () => {
    const response = await finish(turn(''))
    expect(await response.json()).toEqual({ status: 'no_answer' })
    expect(listActivities(requestId).filter((activity) => activity.kind !== 'created')).toHaveLength(0)
    expect(dms).toHaveLength(0)
    expect(getRequest(requestId)?.ownerId).toBeUndefined()
  })

  it('attaches the files of the turn to the last reply of that turn and skips a note that repeats it', async () => {
    addMessage({
      requestId,
      text: 'Earlier answer',
      voice: 'agent',
      origin: 'agent',
      at: new Date(Date.now() - 3600_000).toISOString(),
    })
    replyToRequestTool({ id: 'helper', name: 'helper', createdAt: '' }, { id: requestId, text: 'Looking' })
    replyToRequestTool(
      { id: 'helper', name: 'helper', createdAt: '' },
      { id: requestId, text: 'Here is the report.' },
    )
    await finish(turn('Here is the report.', {}, [citation('file_a', 'report.csv')]))
    expect(uploads.map((upload) => upload.files.map((file) => file.name))).toEqual([['report.csv']])
    const sent = messages()
    expect(sent.map((message) => message.data.text)).toEqual([
      'Earlier answer',
      'Looking',
      'Here is the report.',
    ])
    expect(sent.map((message) => message.data.attachments)).toEqual([
      [],
      [],
      [{ name: 'report.csv', url: 'https://files.example.com/report.csv' }],
    ])
    expect(notes()).toHaveLength(0)
  })

  it('does not send the files of a turn without a reply and lists them for the team', async () => {
    await finish(turn('Saved the export.', {}, [citation('file_a', 'report.csv')]))
    expect(uploads).toHaveLength(0)
    expect(messages()).toHaveLength(0)
    expect(notes().map((note) => note.data.text)).toEqual([
      'Saved the export.',
      'The agent saved files but did not reply, so they were not sent: report.csv',
    ])
  })

  it('still reports a failed response to the rotation', async () => {
    await finish(
      turn('', { status: 'failed', error: { code: 'server_error', message: 'timeout' } }),
      'response.failed',
    )
    expect(String(notes()[0]?.data.text)).toContain('timeout')
    expect(dms).toHaveLength(1)
    expect(dms[0]?.personId).toBe('slack:U0000000002')
  })

  it('keeps the answer of the first webhook format as a team note too', async () => {
    process.env.PROPOLIS_AGENT_TEST_SECRET = 'secret-1'
    const raw = JSON.stringify({
      event: 'answer.done',
      messageId: 'a10',
      answer: 'Nothing to say here',
      metadata: { requestId },
    })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await agentWebhookRoutes({} as never).request('/tech', {
      method: 'POST',
      headers: {
        'x-agent-signature': signAgentPayload('secret-1', timestamp, raw),
        'x-agent-timestamp': timestamp,
      },
      body: raw,
    })
    expect(response.status).toBe(202)
    expect(messages()).toHaveLength(0)
    expect(notes()[0]).toMatchObject({ origin: 'agent', data: { text: 'Nothing to say here' } })
    expect(dms).toHaveLength(0)
  })

  it('posts the final answer as before when the board replies by output', async () => {
    const board = getBoard('tech')
    const agent = board?.settings.agent
    if (!board || !agent) throw new Error('expected the tech board')
    updateBoard('tech', { settings: { ...board.settings, agent: { ...agent, replyMode: 'output' } } })
    await finish(turn('Fixed the export.', {}, [citation('file_a', 'report.csv')]))
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatchObject({
      voice: 'agent',
      origin: 'agent',
      data: {
        text: 'Fixed the export.',
        attachments: [{ name: 'report.csv', url: 'https://files.example.com/report.csv' }],
      },
    })
    expect(notes()).toHaveLength(0)
  })
})
