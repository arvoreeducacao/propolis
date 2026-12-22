import type { Config } from '../config.js'
import { database } from '../db/database.js'
import { getBoard } from '../domain/boards.js'
import { onRequestEvent } from '../domain/events.js'
import { insertActivity } from '../domain/requests.js'
import type { BoardAgent, Request, RequestEvent } from '../domain/types.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import { reportAgentFailure } from '../rules/notices.js'
import { readSecretEnv } from '../secret-env.js'
import { boardBotToken } from '../slack/board-app.js'
import {
  eventAttachments,
  type FileDownloader,
  type InputPart,
  mediaType,
  prepareAttachments,
  slackFileDownloader,
} from './attachments.js'
import { buildBriefing } from './briefing.js'
import { agentEndpointIssue, agentFetch, endpointRefusal } from './endpoint-guard.js'
import { type TriageVerdict, triageApplies, triageMessage } from './triage.js'

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'refused' | 'skipped' | 'cancelled'

export interface DeliveryOptions {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  maxAttempts?: number
  baseDelayMs?: number
  timeoutMs?: number
  download?: FileDownloader
  triageFetch?: typeof fetch
  onAccepted?: AcceptedListener
  onQuiet?: QuietListener
}

export type QuietListener = (request: Request, personId: string) => void

export type AcceptedListener = (request: Request, agent: BoardAgent, responseId: string) => void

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
const DEFAULT_TIMEOUT_MS = 15_000
const FILES_TIMEOUT_MS = 120_000
const QUOTA_CODE = 'insufficient_quota'
const FILE_REJECTION_STATUSES = new Set([400, 413, 415, 422])

export function idempotencyKey(event: RequestEvent): string {
  return `${event.request.id}:${event.name}:${event.activity?.id ?? 0}`
}

const EVENTS_THAT_NEED_ACTION = new Set<RequestEvent['name']>([
  'request.created',
  'request.commented',
  'request.approval_decided',
  'request.writes_settled',
  'request.reminder_due',
  'request.field_changed',
])

export function shouldDispatch(event: RequestEvent): boolean {
  if (!EVENTS_THAT_NEED_ACTION.has(event.name)) return false
  if (event.name === 'request.reminder_due') return true
  const activity = event.activity
  if (!activity) return true
  if (activity.kind === 'internal_note') return false
  if (activity.voice === 'agent') return false
  if (activity.origin === 'agent' || activity.origin === 'api') return false
  return true
}

const FINAL_STATUSES = new Set<DeliveryStatus>(['delivered', 'refused', 'skipped'])

export function wasSummoned(event: RequestEvent): boolean {
  return event.activity?.data.summoned === true
}

export function quietAuthor(agent: BoardAgent, event: RequestEvent): string | undefined {
  if (event.name !== 'request.commented' || wasSummoned(event)) return undefined
  const actorId = event.activity?.actorId
  if (!actorId || actorId === event.request.requesterId) return undefined
  return agent.quietPeople?.includes(actorId) ? actorId : undefined
}

function recordSkip(
  id: string,
  event: RequestEvent,
  agent: BoardAgent,
  verdict: TriageVerdict,
): DeliveryRecord | undefined {
  insertActivity({
    requestId: event.request.id,
    kind: 'internal_note',
    at: new Date().toISOString(),
    origin: 'system',
    data: {
      text: ruleMessages().triageSkipped(agent.name, verdict.reason),
      triage: {
        activityId: event.activity?.id,
        question: verdict.question,
        probability: verdict.probability,
        model: verdict.model,
      },
    },
  })
  insertDelivery(id, event, 'triage')
  updateDelivery(id, { status: 'skipped', attempts: 0 })
  return readDelivery(id)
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

export interface AgentMessage {
  text: string
  thread: string
  metadata: Record<string, string>
  parts?: InputPart[]
}

export interface AgentCall {
  url: string
  body: unknown
}

export function responsesUrl(endpoint: string): string {
  const url = new URL(endpoint)
  if (!url.pathname.endsWith('/responses')) url.pathname = `${url.pathname.replace(/\/+$/, '')}/responses`
  return url.toString()
}

export function agentCall(agent: BoardAgent, message: AgentMessage): AgentCall {
  if (!agent.model) {
    return {
      url: agent.endpoint,
      body: { text: message.text, threadKey: message.thread, metadata: message.metadata },
    }
  }
  const parts = message.parts ?? []
  return {
    url: responsesUrl(agent.endpoint),
    body: {
      model: agent.model,
      input:
        parts.length > 0
          ? [
              {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: message.text }, ...parts],
              },
            ]
          : message.text,
      background: true,
      conversation: message.thread,
      metadata: message.metadata,
    },
  }
}

function acceptedId(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { messageId?: unknown; id?: unknown }
    if (typeof parsed.messageId === 'string') return parsed.messageId
    if (typeof parsed.id === 'string') return parsed.id
  } catch {
    return undefined
  }
  return undefined
}

export interface AgentPostResult {
  outcome: 'delivered' | 'refused' | 'retry' | 'failed'
  status?: number
  messageId?: string
  error?: string
}

export function agentHeaders(agent: BoardAgent, idempotency?: string): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = readSecretEnv('agent', agent.tokenEnv)
  if (token) headers.authorization = `Bearer ${token}`
  if (idempotency) headers['idempotency-key'] = idempotency
  return headers
}

export async function postToAgent(
  agent: BoardAgent,
  call: AgentCall,
  idempotency: string | undefined,
  options: DeliveryOptions = {},
): Promise<AgentPostResult> {
  const doFetch = options.fetchImpl ?? agentFetch
  let response: Response
  try {
    response = await doFetch(call.url, {
      method: 'POST',
      headers: agentHeaders(agent, idempotency),
      body: JSON.stringify(call.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      redirect: 'manual',
    })
  } catch (error) {
    const refusal = endpointRefusal(error)
    if (refusal) return { outcome: 'failed', error: refusal }
    return { outcome: 'retry', error: error instanceof Error ? error.message : String(error) }
  }
  const text = await response.text().catch(() => '')
  if (response.ok) return { outcome: 'delivered', status: response.status, messageId: acceptedId(text) }
  if (response.status === 409) {
    const code = REFUSAL_CODES.find((candidate) => text.includes(candidate))
    if (code) return { outcome: 'refused', status: 409, error: code }
  }
  if (response.status === 429 && text.includes(QUOTA_CODE)) {
    return { outcome: 'refused', status: 429, error: 'agent_over_cap' }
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
  if (existing && FINAL_STATUSES.has(existing.status)) return existing
  const quiet = quietAuthor(agent, event)
  if (quiet) {
    insertDelivery(id, event, 'quiet')
    updateDelivery(id, { status: 'skipped', attempts: 0 })
    options.onQuiet?.(event.request, quiet)
    return readDelivery(id)
  }
  if (!existing && !wasSummoned(event) && triageApplies(agent, event)) {
    const verdict = await triageMessage(agent, event, { fetchImpl: options.triageFetch })
    if (!verdict.wake) return recordSkip(id, event, agent, verdict)
  }
  const attachments = agent.model ? eventAttachments(event) : []
  const prepared =
    attachments.length > 0
      ? await prepareAttachments(attachments, options.download ?? defaultDownloader(event.request.boardId))
      : { parts: [], notes: [], sent: [] }
  const briefing = buildBriefing(event)
  const message = (notes: string[], parts: InputPart[]): AgentMessage => ({
    text:
      notes.length > 0
        ? [briefing, '', 'Attachments not sent to you:', ...notes.map((note) => `- ${note}`)].join('\n')
        : briefing,
    thread: event.request.id,
    metadata: { requestId: event.request.id, event: event.name },
    parts,
  })
  let withFiles = prepared.parts.length > 0
  let call = agentCall(agent, message(prepared.notes, prepared.parts))
  const postOptions =
    prepared.parts.length > 0 ? { ...options, timeoutMs: options.timeoutMs ?? FILES_TIMEOUT_MS } : options
  insertDelivery(id, event, call.url)
  const maxAttempts = options.maxAttempts ?? 5
  const baseDelay = options.baseDelayMs ?? 1000
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let attempts = 0
  let last: AgentPostResult = { outcome: 'failed', error: 'no attempt made' }
  while (attempts < maxAttempts) {
    attempts += 1
    last = await postToAgent(agent, call, id, postOptions)
    if (last.outcome === 'failed' && FILE_REJECTION_STATUSES.has(last.status ?? 0) && withFiles) {
      const reason = `the agent platform refused the request with the files (${last.error})`
      const notes = [
        ...prepared.notes,
        ...prepared.sent.map((item) => `${item.name} (${mediaType(item)}): ${reason}`),
      ]
      call = agentCall(agent, message(notes, []))
      withFiles = false
      last = await postToAgent(agent, call, id, options)
    }
    if (last.outcome !== 'retry') break
    updateDelivery(id, { status: 'pending', attempts, lastError: last.error })
    if (attempts < maxAttempts) await sleep(baseDelay * 2 ** (attempts - 1))
  }
  const status: DeliveryStatus =
    last.outcome === 'delivered' ? 'delivered' : last.outcome === 'refused' ? 'refused' : 'failed'
  updateDelivery(id, { status, attempts, messageId: last.messageId, lastError: last.error })
  if (status === 'delivered' && last.messageId) options.onAccepted?.(event.request, agent, last.messageId)
  return readDelivery(id)
}

export function markDeliveryCancelled(requestId: string, responseId: string): void {
  database()
    .prepare(
      "UPDATE deliveries SET status = 'cancelled', updated_at = ? WHERE request_id = ? AND message_id = ? AND status = 'delivered'",
    )
    .run(new Date().toISOString(), requestId, responseId)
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
  const issue = agentEndpointIssue(agent.endpoint)
  if (issue) return { ok: false, error: `endpoint ${issue}` }
  const result = await postToAgent(
    agent,
    agentCall(agent, {
      text: `Connection test from the ${board.name} board. No action is needed.`,
      thread: `test:${board.id}`,
      metadata: { event: 'test', boardId: board.id },
    }),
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

let fallbackSlackToken: string | undefined

function defaultDownloader(boardId: string): FileDownloader {
  return slackFileDownloader(boardBotToken(boardId) ?? fallbackSlackToken)
}

export function startAgentDispatcher(
  config: Config,
  hooks: { onAccepted?: AcceptedListener; onQuiet?: QuietListener } = {},
): () => void {
  fallbackSlackToken = config.slack.botToken
  return onRequestEvent(async (event) => {
    const delivery = await deliverEvent(event, hooks)
    const overCap = delivery?.status === 'refused' && delivery.lastError === 'agent_over_cap'
    if (delivery?.status === 'failed' || overCap) {
      await reportAgentFailure(event.request.id, delivery.lastError ?? 'unknown error', config.baseUrl).catch(
        (error) => console.error('could not report the agent failure', error),
      )
    }
  })
}
