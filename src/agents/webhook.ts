import { createHmac, timingSafeEqual } from 'node:crypto'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import type { Config } from '../config.js'
import { database } from '../db/database.js'
import { getBoard } from '../domain/boards.js'
import {
  addInternalNote,
  addMessage,
  getRequest,
  insertActivity,
  listActivities,
} from '../domain/requests.js'
import type { Activity, Board, BoardAgent, Request as BoardRequest } from '../domain/types.js'
import { reportAgentFailure } from '../rules/notices.js'
import { readSecretEnv } from '../secret-env.js'
import { responsesUrl } from './dispatcher.js'
import { agentFetch } from './endpoint-guard.js'
import { type FileCitation, fileCitations, publishAgentFiles } from './output-files.js'

const MAX_AGE_SECONDS = 300
const MAX_FUTURE_SECONDS = 60
const DEFAULT_PREFIX = 'x-agent'
const RESPONSE_TIMEOUT_MS = 10_000

const answerSchema = z.object({
  event: z.enum(['answer.done', 'answer.failed']),
  messageId: z.string().optional(),
  text: z.string().optional(),
  answer: z.string().nullish(),
  metadata: z.object({ requestId: z.string().nullish() }).passthrough().nullish(),
})

const standardEventSchema = z.object({
  id: z.string().optional(),
  type: z.string(),
  data: z.object({ id: z.string().optional() }).passthrough().nullish(),
})

const responseSchema = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.number().nullish(),
  output: z
    .array(
      z
        .object({
          type: z.string(),
          content: z
            .array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())
            .optional(),
        })
        .passthrough(),
    )
    .nullish(),
  error: z.object({ message: z.string().nullish() }).passthrough().nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
})

type AgentResponse = z.infer<typeof responseSchema>

export interface AgentWebhookOptions {
  fetchImpl?: typeof fetch
  onFilesPublished?: (work: Promise<number>) => void
}

type Verdict = 'ok' | 'bad_signature' | 'stale'

function freshness(timestamp: string, nowSeconds: number): Verdict {
  if (!/^\d+$/.test(timestamp)) return 'bad_signature'
  const age = nowSeconds - Number(timestamp)
  if (age > MAX_AGE_SECONDS || age < -MAX_FUTURE_SECONDS) return 'stale'
  return 'ok'
}

export function signAgentPayload(secret: string, timestamp: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

export function verifyAgentSignature(input: {
  secret: string
  timestamp: string
  rawBody: string
  signature: string
  nowSeconds: number
}): Verdict {
  const sent = Number(input.timestamp)
  if (!Number.isFinite(sent)) return 'bad_signature'
  const age = input.nowSeconds - sent
  if (age > MAX_AGE_SECONDS || age < -MAX_FUTURE_SECONDS) return 'stale'
  const expected = Buffer.from(signAgentPayload(input.secret, input.timestamp, input.rawBody), 'hex')
  const received = Buffer.from(input.signature.replace(/^sha256=/, ''), 'hex')
  if (received.length !== expected.length) return 'bad_signature'
  return timingSafeEqual(received, expected) ? 'ok' : 'bad_signature'
}

function standardKey(secret: string): Buffer {
  return secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret)
}

export function signStandardPayload(secret: string, id: string, timestamp: string, rawBody: string): string {
  return createHmac('sha256', standardKey(secret)).update(`${id}.${timestamp}.${rawBody}`).digest('base64')
}

export function verifyStandardSignature(input: {
  secret: string
  id: string
  timestamp: string
  rawBody: string
  signature: string
  nowSeconds: number
}): Verdict {
  const fresh = freshness(input.timestamp, input.nowSeconds)
  if (fresh !== 'ok') return fresh
  const expected = Buffer.from(
    signStandardPayload(input.secret, input.id, input.timestamp, input.rawBody),
    'base64',
  )
  for (const entry of input.signature.split(' ')) {
    const [version, value] = entry.split(',', 2)
    if (version !== 'v1' || !value) continue
    const received = Buffer.from(value, 'base64')
    if (received.length === expected.length && timingSafeEqual(received, expected)) return 'ok'
  }
  return 'bad_signature'
}

function headerPrefixes(): string[] {
  const configured = (process.env.AGENT_SIGNATURE_HEADER_PREFIX ?? DEFAULT_PREFIX).toLowerCase()
  return configured === DEFAULT_PREFIX ? [DEFAULT_PREFIX] : [configured, DEFAULT_PREFIX]
}

function readHeader(headers: Headers, suffix: string): string | undefined {
  for (const prefix of headerPrefixes()) {
    const value = headers.get(`${prefix}-${suffix}`)
    if (value) return value
  }
  return undefined
}

function markFirstSeen(requestId: string, rule: string): boolean {
  const seen = database()
    .prepare('SELECT 1 FROM rule_marks WHERE request_id = ? AND rule = ?')
    .get(requestId, rule)
  if (seen) return false
  database()
    .prepare('INSERT INTO rule_marks (request_id, rule, at) VALUES (?, ?, ?)')
    .run(requestId, rule, new Date().toISOString())
  return true
}

function sameAgent(one: BoardAgent, other: BoardAgent): boolean {
  return (
    one.secretEnv !== undefined &&
    one.secretEnv === other.secretEnv &&
    one.endpoint === other.endpoint &&
    one.model === other.model
  )
}

function answeredRequest(
  requestId: string,
  board: Board,
  agent: BoardAgent,
): { request: BoardRequest; agent: BoardAgent } | undefined {
  const request = getRequest(requestId)
  if (!request) return undefined
  if (request.boardId === board.id) return { request, agent }
  const other = getBoard(request.boardId)?.settings.agent
  return other?.enabled && sameAgent(agent, other) ? { request, agent: other } : undefined
}

function repliesByTool(agent: BoardAgent): boolean {
  return agent.replyMode === 'tool'
}

function recordTurnOutput(requestId: string, text: string): void {
  insertActivity({
    requestId,
    kind: 'internal_note',
    at: new Date().toISOString(),
    origin: 'agent',
    data: { text },
  })
}

function turnReplies(requestId: string, startedAt: number | undefined): Activity[] {
  if (startedAt === undefined) return []
  return listActivities(requestId).filter(
    (activity) =>
      activity.kind === 'message' &&
      activity.voice === 'agent' &&
      activity.origin === 'agent' &&
      Date.parse(activity.at) >= startedAt,
  )
}

interface FilesInput {
  agent: BoardAgent
  responseId: string
  requestId: string
  activityId: number
  citations: FileCitation[]
  fetchImpl: typeof fetch
  onFilesPublished?: (work: Promise<number>) => void
}

function publishFiles(input: FilesInput): void {
  const work = publishAgentFiles({
    agent: input.agent,
    responseId: input.responseId,
    requestId: input.requestId,
    activityId: input.activityId,
    citations: input.citations,
    fetchImpl: input.fetchImpl,
  }).catch((error) => {
    console.error('could not publish the agent files', error instanceof Error ? error.message : error)
    return 0
  })
  input.onFilesPublished?.(work)
}

function settleToolTurn(input: Omit<FilesInput, 'activityId'> & { text: string; startedAt?: number }): void {
  const replies = turnReplies(input.requestId, input.startedAt)
  if (input.text && !replies.some((reply) => String(reply.data.text ?? '').trim() === input.text)) {
    recordTurnOutput(input.requestId, input.text)
  }
  if (input.citations.length === 0) return
  const lastReply = replies.at(-1)
  if (!lastReply) {
    const names = input.citations.map((citation) => citation.filename).join(', ')
    addInternalNote(
      input.requestId,
      `The agent saved files but did not reply, so they were not sent: ${names}`,
    )
    return
  }
  publishFiles({ ...input, activityId: lastReply.id })
}

function outputText(response: AgentResponse): string {
  return (response.output ?? [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n\n')
    .trim()
}

async function readResponse(
  agent: BoardAgent,
  responseId: string,
  fetchImpl: typeof fetch,
): Promise<AgentResponse | undefined> {
  const url = `${responsesUrl(agent.endpoint)}/${encodeURIComponent(responseId)}`
  const token = readSecretEnv('agent', agent.tokenEnv)
  try {
    const answer = await fetchImpl(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
    })
    if (!answer.ok) return undefined
    const parsed = responseSchema.safeParse(await answer.json())
    return parsed.success && parsed.data.id === responseId ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function standardAnswer(
  c: Context,
  config: Config,
  board: Board,
  agent: BoardAgent,
  rawBody: string,
  options: { fetchImpl: typeof fetch; onFilesPublished?: (work: Promise<number>) => void },
): Promise<Response> {
  const { fetchImpl } = options
  let event: z.infer<typeof standardEventSchema>
  try {
    event = standardEventSchema.parse(JSON.parse(rawBody))
  } catch {
    return c.json({ error: 'invalid_body' }, 400)
  }
  if (event.type !== 'response.completed' && event.type !== 'response.failed') {
    return c.json({ status: 'ignored' }, 202)
  }
  const responseId = event.data?.id
  if (!responseId) return c.json({ status: 'ignored' }, 202)
  if (!agent.model) return c.json({ error: 'agent_not_on_responses' }, 409)
  const response = await readResponse(agent, responseId, fetchImpl)
  if (!response) return c.json({ error: 'response_unavailable' }, 502)
  const requestId = response.metadata?.requestId
  if (!requestId) return c.json({ status: 'ignored' }, 202)
  const answered = answeredRequest(requestId, board, agent)
  if (!answered) return c.json({ status: 'ignored' }, 202)
  const { request } = answered
  const completed = event.type === 'response.completed'
  const text = completed ? outputText(response) : ''
  const citations = completed ? fileCitations(response.output) : []
  if (completed && !text && citations.length === 0) return c.json({ status: 'no_answer' }, 202)
  if (!markFirstSeen(request.id, `response:${event.type}:${responseId}`)) {
    return c.json({ status: 'duplicate' }, 202)
  }
  const files = {
    agent: answered.agent,
    responseId,
    requestId: request.id,
    citations,
    fetchImpl,
    onFilesPublished: options.onFilesPublished,
  }
  if (completed && repliesByTool(answered.agent)) {
    settleToolTurn({
      ...files,
      text,
      startedAt: response.created_at ? response.created_at * 1000 : undefined,
    })
  } else if (completed) {
    if (!text) return c.json({ status: 'no_answer' }, 202)
    const activity = addMessage({ requestId: request.id, text, voice: 'agent', origin: 'agent' })
    if (activity && citations.length > 0) publishFiles({ ...files, activityId: activity.id })
  } else {
    const reason = response.error?.message
    addInternalNote(request.id, `The agent failed to answer${reason ? `: ${reason}` : '.'}`)
    await reportAgentFailure(request.id, reason || 'response.failed', config.baseUrl).catch((error) =>
      console.error('could not report the agent failure', error),
    )
  }
  return c.json({ status: 'accepted' }, 202)
}

export function agentWebhookRoutes(config: Config, options: AgentWebhookOptions = {}): Hono {
  const fetchImpl = options.fetchImpl ?? agentFetch
  const app = new Hono()
  app.post('/:boardId', async (c) => {
    const board = getBoard(c.req.param('boardId'))
    const agent = board?.settings.agent
    if (!board || !agent?.enabled) return c.json({ error: 'agent_not_configured' }, 404)
    const secret = readSecretEnv('agent', agent.secretEnv)
    if (!secret) return c.json({ error: 'agent_secret_missing' }, 503)
    const rawBody = await c.req.text()
    const headers = c.req.raw.headers
    const standardId = headers.get('webhook-id')
    const standardTimestamp = headers.get('webhook-timestamp')
    const standardSignature = headers.get('webhook-signature')
    if (standardId && standardTimestamp && standardSignature) {
      const verdict = verifyStandardSignature({
        secret,
        id: standardId,
        timestamp: standardTimestamp,
        rawBody,
        signature: standardSignature,
        nowSeconds: Date.now() / 1000,
      })
      if (verdict !== 'ok') return c.json({ error: verdict }, 401)
      return standardAnswer(c, config, board, agent, rawBody, {
        fetchImpl,
        onFilesPublished: options.onFilesPublished,
      })
    }
    const timestamp = readHeader(headers, 'timestamp')
    const signature = readHeader(headers, 'signature')
    if (!timestamp || !signature) return c.json({ error: 'missing_signature' }, 401)
    const verdict = verifyAgentSignature({
      secret,
      timestamp,
      rawBody,
      signature,
      nowSeconds: Date.now() / 1000,
    })
    if (verdict !== 'ok') return c.json({ error: verdict }, 401)
    let payload: z.infer<typeof answerSchema>
    try {
      payload = answerSchema.parse(JSON.parse(rawBody))
    } catch {
      return c.json({ error: 'invalid_body' }, 400)
    }
    const requestId = payload.metadata?.requestId
    if (!requestId) return c.json({ status: 'ignored' }, 202)
    const answered = answeredRequest(requestId, board, agent)
    if (!answered) return c.json({ status: 'ignored' }, 202)
    const { request } = answered
    const text = (payload.answer ?? payload.text)?.trim()
    if (payload.event === 'answer.done' && !text) return c.json({ status: 'no_answer' }, 202)
    if (payload.messageId && !markFirstSeen(request.id, `answer:${payload.event}:${payload.messageId}`)) {
      return c.json({ status: 'duplicate' }, 202)
    }
    if (payload.event === 'answer.done' && repliesByTool(answered.agent)) {
      recordTurnOutput(request.id, text as string)
    } else if (payload.event === 'answer.done') {
      addMessage({ requestId: request.id, text: text as string, voice: 'agent', origin: 'agent' })
    } else {
      addInternalNote(request.id, `The agent failed to answer${payload.text ? `: ${payload.text}` : '.'}`)
      await reportAgentFailure(request.id, payload.text || 'answer.failed', config.baseUrl).catch((error) =>
        console.error('could not report the agent failure', error),
      )
    }
    return c.json({ status: 'accepted' }, 202)
  })
  return app
}
