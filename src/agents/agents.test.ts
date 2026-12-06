import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { addInternalNote, addMessage, createRequest, listActivities } from '../domain/requests.js'
import type { RequestEvent } from '../domain/types.js'
import { deliverEvent, testAgentEndpoint } from './dispatcher.js'
import { agentWebhookRoutes, signAgentPayload } from './webhook.js'

const ENDPOINT = 'https://agent.example.com/messages'

function setup(): { requestId: string } {
  setDatabase(openDatabase(':memory:'))
  clearRequestEventListeners()
  process.env.TEST_AGENT_TOKEN = 'token-1'
  process.env.TEST_AGENT_SECRET = 'secret-1'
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
        tokenEnv: 'TEST_AGENT_TOKEN',
        secretEnv: 'TEST_AGENT_SECRET',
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
