import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { database } from '../db/database.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { bindSlackThread, createRequest, getRequest, listActivities } from '../domain/requests.js'
import type { Request, RequestEvent } from '../domain/types.js'
import { deliverEvent } from './dispatcher.js'
import { configureAgentProgress, narrationStatus, stopAgentResponse, watchAgentResponse } from './progress.js'

const BASE = 'https://agents.example.com/v1'
const CHANNEL = 'C0TECH'
const THREAD = '1700000000.000100'

interface SlackCall {
  method: string
  token: string | null
  body: Record<string, unknown>
}

interface AgentCall {
  method: string
  url: string
  authorization: string | null
}

function setup(): Request {
  openTestDatabase()
  clearRequestEventListeners()
  process.env.PROPOLIS_AGENT_TEST_TOKEN = 'token-1'
  createBoard({
    id: 'tech',
    name: 'Tech',
    prefix: 'REQ-',
    settings: {
      ...defaultSettings(),
      agent: {
        enabled: true,
        name: 'Helper',
        endpoint: BASE,
        model: 'support',
        tokenEnv: 'PROPOLIS_AGENT_TEST_TOKEN',
      },
    },
  })
  const created = createRequest({
    boardId: 'tech',
    title: 'Export is empty',
    description: 'The CSV has no rows',
    fields: {},
    requesterId: 'slack:U1',
  })
  bindSlackThread(created.id, { channel: CHANNEL, threadTs: THREAD, source: 'channel' })
  const request = getRequest(created.id)
  if (!request) throw new Error('expected the request')
  return request
}

function harness(answers: Array<Record<string, unknown> | number>) {
  const slackCalls: SlackCall[] = []
  const agentCalls: AgentCall[] = []
  let clock = Date.parse('2026-12-15T12:00:00Z')
  const slackFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    slackCalls.push({
      method: String(_url).replace('https://slack.com/api/', ''),
      token: headers.get('authorization'),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    })
    return Response.json({ ok: true })
  }) as unknown as typeof fetch
  const agentFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    agentCalls.push({
      method: init?.method ?? 'GET',
      url: String(url),
      authorization: new Headers(init?.headers).get('authorization'),
    })
    const answer = answers.shift() ?? { id: 'resp_1', status: 'in_progress', output: [] }
    return typeof answer === 'number' ? new Response('{}', { status: answer }) : Response.json(answer)
  }) as unknown as typeof fetch
  configureAgentProgress(
    { slack: { botToken: 'xoxb-main' } },
    { agentFetch, slackFetch, pollMs: 1_000, keepAliveMs: 60_000, maxMs: 30 * 60_000, now: () => clock },
  )
  const advance = async (ms: number) => {
    clock += ms
    await vi.advanceTimersByTimeAsync(ms)
  }
  const statuses = () =>
    slackCalls.filter((call) => call.method === 'assistant.threads.setStatus').map((call) => call.body.status)
  return { slackCalls, agentCalls, advance, statuses }
}

function running(line?: string) {
  return {
    id: 'resp_1',
    status: 'in_progress',
    output: line ? [{ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: line }] }] : [],
  }
}

function eventFor(request: Request): RequestEvent {
  return { name: 'request.created', request }
}

describe('the agent status in the Slack thread', () => {
  let request: Request
  beforeEach(() => {
    vi.useFakeTimers()
    request = setup()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shows the agent's own line while the response runs and clears it when the response ends", async () => {
    const { slackCalls, agentCalls, advance, statuses } = harness([
      running(),
      running('Looking up the export job in the logs.\nIt runs every night.'),
      running('Looking up the export job in the logs.'),
      { id: 'resp_1', status: 'completed', output: [] },
    ])
    watchAgentResponse(request, { enabled: true, name: 'Helper', endpoint: BASE, model: 'support' }, 'resp_1')
    await advance(0)
    for (let step = 0; step < 4; step += 1) await advance(1_000)

    expect(slackCalls[0]).toMatchObject({
      method: 'agents.sessions.setStatus',
      token: 'Bearer xoxb-main',
      body: { channel_id: CHANNEL, thread_ts: THREAD, status: 'processing' },
    })
    expect(statuses()).toEqual(['reading the request…', 'looking up the export job in the logs…', ''])
    expect(slackCalls.at(-1)).toMatchObject({
      method: 'agents.sessions.setStatus',
      body: { status: 'active' },
    })
    expect(agentCalls[0]).toEqual({
      method: 'GET',
      url: `${BASE}/responses/resp_1`,
      authorization: null,
    })
    await advance(5_000)
    expect(agentCalls).toHaveLength(4)
  })

  it('sends the same line again before Slack lets it expire', async () => {
    const answers: Array<Record<string, unknown>> = [running('Reading the logs.')]
    const { advance, statuses } = harness(answers)
    watchAgentResponse(request, { enabled: true, name: 'Helper', endpoint: BASE, model: 'support' }, 'resp_1')
    await advance(0)
    await advance(1_000)
    for (let step = 0; step < 60; step += 1) await advance(1_000)
    expect(statuses()).toEqual(['reading the request…', 'reading the logs…', 'reading the logs…'])
    answers.push({ id: 'resp_1', status: 'completed', output: [] })
    await advance(1_000)
    expect(statuses().at(-1)).toBe('')
  })

  it('starts watching when the agent accepts a request with a Slack thread, and stops on request from Slack', async () => {
    const { slackCalls, agentCalls, advance, statuses } = harness([
      { id: 'resp_1', object: 'response', status: 'queued' },
      { id: 'resp_1', status: 'cancelled', output: [] },
    ])
    const delivery = await deliverEvent(eventFor(request), {
      fetchImpl: async () => Response.json({ id: 'resp_1', status: 'queued' }),
      sleep: async () => undefined,
      onAccepted: watchAgentResponse,
    })
    expect(delivery).toMatchObject({ status: 'delivered', messageId: 'resp_1' })
    await advance(0)
    await advance(1_000)

    const result = await stopAgentResponse({ channel: CHANNEL, threadTs: THREAD, stoppedBy: 'Davi' })
    expect(result).toBe('stopped')
    const cancel = agentCalls.find((call) => call.method === 'POST')
    expect(cancel).toEqual({
      method: 'POST',
      url: `${BASE}/responses/resp_1/cancel`,
      authorization: 'Bearer token-1',
    })
    expect(statuses().at(-1)).toBe('')
    expect(slackCalls.at(-1)).toMatchObject({
      method: 'agents.sessions.setStatus',
      body: { status: 'active' },
    })
    const note = listActivities(request.id).find((activity) => activity.kind === 'internal_note')
    expect(note?.data.text).toBe('Davi stopped Helper in Slack. This answer will not come.')
    const row = database().prepare('SELECT status FROM deliveries WHERE request_id = ?').get(request.id) as {
      status: string
    }
    expect(row.status).toBe('cancelled')

    const calls = agentCalls.length
    await advance(5_000)
    expect(agentCalls).toHaveLength(calls)
    expect(await stopAgentResponse({ channel: CHANNEL, threadTs: THREAD })).toBe('idle')
  })

  it('says in the note when the agent did not confirm the stop, and keeps the delivery as it was', async () => {
    const { advance } = harness([running(), 404])
    watchAgentResponse(request, { enabled: true, name: 'Helper', endpoint: BASE, model: 'support' }, 'resp_1')
    await advance(1_000)
    expect(await stopAgentResponse({ channel: CHANNEL, threadTs: THREAD })).toBe('not_confirmed')
    const note = listActivities(request.id).find((activity) => activity.kind === 'internal_note')
    expect(note?.data.text).toBe(
      'Someone asked Helper to stop in Slack, but the agent did not confirm. The answer may still come.',
    )
  })

  it('gives up after the response cannot be read five times in a row', async () => {
    const { advance, statuses } = harness([500, 500, 500, 500, 500])
    watchAgentResponse(request, { enabled: true, name: 'Helper', endpoint: BASE, model: 'support' }, 'resp_1')
    await advance(0)
    for (let step = 0; step < 5; step += 1) await advance(1_000)
    expect(statuses()).toEqual(['reading the request…', ''])
  })

  it('ignores a request without a Slack thread, an agent without the responses API and an unknown thread', async () => {
    const { slackCalls } = harness([])
    watchAgentResponse(
      { ...request, slack: undefined },
      { enabled: true, name: 'H', endpoint: BASE, model: 'x' },
      'r',
    )
    watchAgentResponse(request, { enabled: true, name: 'Helper', endpoint: BASE }, 'resp_1')
    expect(slackCalls).toHaveLength(0)
    expect(await stopAgentResponse({ channel: CHANNEL, threadTs: '1.2' })).toBe('idle')
  })
})

describe('the status line made from what the agent wrote', () => {
  it('keeps the first line, lowercases a sentence and ends it with an ellipsis', () => {
    expect(narrationStatus('Looking up the invoice.\nMore detail.')).toBe('looking up the invoice…')
    expect(narrationStatus('  SQL first: ')).toBe('SQL first…')
    expect(narrationStatus('...')).toBe('')
    expect(narrationStatus('a'.repeat(300))).toHaveLength(120)
  })
})
