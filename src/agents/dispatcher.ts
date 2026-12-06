import type { Config } from '../config.js'
import { database } from '../db/database.js'
import { getBoard } from '../domain/boards.js'
import { onRequestEvent } from '../domain/events.js'
import type { BoardAgent, RequestEvent } from '../domain/types.js'
import { reportAgentFailure } from '../rules/notices.js'
import { buildBriefing } from './briefing.js'

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'refused'

export interface DeliveryOptions {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  maxAttempts?: number
  baseDelayMs?: number
  timeoutMs?: number
}

export interface DeliveryRecord {
  id: string
  requestId: string
  event: string
  endpoint: string
  status: DeliveryStatus
  attempts: number
  messageId?: string
  lastError?: string
}

interface DeliveryRow {
  id: string
  request_id: string
  event: string
  endpoint: string
  status: DeliveryStatus
  attempts: number
  message_id: string | null
  last_error: string | null
}

const REFUSAL_CODES = ['agent_paused', 'agent_over_cap']

export function idempotencyKey(event: RequestEvent): string {
  return `${event.request.id}:${event.name}:${event.activity?.id ?? 0}`
}

const EVENTS_THAT_NEED_ACTION = new Set<RequestEvent['name']>(['request.created', 'request.commented'])

export function shouldDispatch(event: RequestEvent): boolean {
  if (!EVENTS_THAT_NEED_ACTION.has(event.name)) return false
  const activity = event.activity
  if (!activity) return true
  if (activity.kind === 'internal_note') return false
  if (activity.voice === 'agent') return false
  if (activity.origin === 'agent' || activity.origin === 'api') return false
  return true
}

function agentFor(boardId: string): BoardAgent | undefined {
  const agent = getBoard(boardId)?.settings.agent
  return agent?.enabled ? agent : undefined
}

function readDelivery(id: string): DeliveryRecord | undefined {
  const row = database().prepare('SELECT * FROM deliveries WHERE id = ?').get(id) as DeliveryRow | undefined
  return row ? toRecord(row) : undefined
}

function toRecord(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    event: row.event,
    endpoint: row.endpoint,
    status: row.status,
    attempts: row.attempts,
    messageId: row.message_id ?? undefined,
    lastError: row.last_error ?? undefined,
  }
}

function insertDelivery(id: string, event: RequestEvent, endpoint: string): void {
  const now = new Date().toISOString()
  database()
    .prepare(
      `INSERT INTO deliveries (id, request_id, event, endpoint, status, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = 'pending', attempts = 0, last_error = NULL, updated_at = excluded.updated_at`,
    )
    .run(id, event.request.id, event.name, endpoint, now, now)
}

function updateDelivery(
  id: string,
  patch: { status: DeliveryStatus; attempts: number; messageId?: string; lastError?: string },
): void {
  database()
    .prepare(
      'UPDATE deliveries SET status = ?, attempts = ?, message_id = COALESCE(?, message_id), last_error = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      patch.status,
      patch.attempts,
      patch.messageId ?? null,
      patch.lastError ?? null,
      new Date().toISOString(),
      id,
    )
}

export interface AgentPostResult {
  outcome: 'delivered' | 'refused' | 'retry' | 'failed'
  status?: number
  messageId?: string
  error?: string
}

export function agentHeaders(agent: BoardAgent, idempotency?: string): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = agent.tokenEnv ? process.env[agent.tokenEnv] : undefined
  if (token) headers.authorization = `Bearer ${token}`
  if (idempotency) headers['idempotency-key'] = idempotency
  return headers
}

export async function postToAgent(
  agent: BoardAgent,
  body: unknown,
  idempotency: string | undefined,
  options: DeliveryOptions = {},
): Promise<AgentPostResult> {
  const doFetch = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(agent.endpoint, {
      method: 'POST',
      headers: agentHeaders(agent, idempotency),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    })
  } catch (error) {
    return { outcome: 'retry', error: error instanceof Error ? error.message : String(error) }
  }
  const text = await response.text().catch(() => '')
  if (response.ok) {
    let messageId: string | undefined
    try {
      const parsed = JSON.parse(text) as { messageId?: unknown }
      if (typeof parsed.messageId === 'string') messageId = parsed.messageId
    } catch {
      messageId = undefined
    }
    return { outcome: 'delivered', status: response.status, messageId }
  }
  if (response.status === 409) {
    const code = REFUSAL_CODES.find((candidate) => text.includes(candidate))
    if (code) return { outcome: 'refused', status: 409, error: code }
  }
  const error = `http ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`
  if (response.status >= 500 || response.status === 429)
    return { outcome: 'retry', status: response.status, error }
  return { outcome: 'failed', status: response.status, error }
}

export async function deliverEvent(
  event: RequestEvent,
  options: DeliveryOptions = {},
): Promise<DeliveryRecord | undefined> {
  const agent = agentFor(event.request.boardId)
  if (!agent || !shouldDispatch(event)) return undefined
  const id = idempotencyKey(event)
  const existing = readDelivery(id)
  if (existing && (existing.status === 'delivered' || existing.status === 'refused')) return existing
  insertDelivery(id, event, agent.endpoint)
  const body = {
    text: buildBriefing(event),
    threadKey: event.request.id,
    metadata: { requestId: event.request.id, event: event.name },
  }
  const maxAttempts = options.maxAttempts ?? 5
  const baseDelay = options.baseDelayMs ?? 1000
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let attempts = 0
  let last: AgentPostResult = { outcome: 'failed', error: 'no attempt made' }
  while (attempts < maxAttempts) {
    attempts += 1
    last = await postToAgent(agent, body, id, options)
    if (last.outcome !== 'retry') break
    updateDelivery(id, { status: 'pending', attempts, lastError: last.error })
    if (attempts < maxAttempts) await sleep(baseDelay * 2 ** (attempts - 1))
  }
  const status: DeliveryStatus =
    last.outcome === 'delivered' ? 'delivered' : last.outcome === 'refused' ? 'refused' : 'failed'
  updateDelivery(id, { status, attempts, messageId: last.messageId, lastError: last.error })
  return readDelivery(id)
}

export interface AgentTestResult {
  ok: boolean
  status?: number
  messageId?: string
  error?: string
}

export async function testAgentEndpoint(
  boardId: string,
  options: DeliveryOptions = {},
): Promise<AgentTestResult> {
  const board = getBoard(boardId)
  const agent = board?.settings.agent
  if (!board || !agent) return { ok: false, error: 'board has no agent configured' }
  if (!/^https?:\/\//.test(agent.endpoint))
    return { ok: false, error: 'endpoint must be an http or https url' }
  const result = await postToAgent(
    agent,
    {
      text: `Connection test from the ${board.name} board. No action is needed.`,
      threadKey: `test:${board.id}`,
      metadata: { event: 'test', boardId: board.id },
    },
    `test:${board.id}:${Date.now()}`,
    { ...options, timeoutMs: options.timeoutMs ?? 10_000 },
  )
  return {
    ok: result.outcome === 'delivered',
    status: result.status,
    messageId: result.messageId,
    error: result.error,
  }
}

export function startAgentDispatcher(config: Config): () => void {
  return onRequestEvent(async (event) => {
    const delivery = await deliverEvent(event)
    if (delivery?.status === 'failed') {
      await reportAgentFailure(event.request.id, delivery.lastError ?? 'unknown error', config.baseUrl).catch(
        (error) => console.error('could not report the agent failure', error),
      )
    }
  })
}
