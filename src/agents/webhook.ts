import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import type { Config } from '../config.js'
import { database } from '../db/database.js'
import { getBoard } from '../domain/boards.js'
import { addInternalNote, addMessage, getRequest } from '../domain/requests.js'
import { reportAgentFailure } from '../rules/notices.js'

const MAX_AGE_SECONDS = 300
const MAX_FUTURE_SECONDS = 60
const DEFAULT_PREFIX = 'x-agent'

const answerSchema = z.object({
  event: z.enum(['answer.done', 'answer.failed']),
  messageId: z.string().optional(),
  text: z.string().optional(),
  answer: z.string().nullish(),
  metadata: z.object({ requestId: z.string().nullish() }).passthrough().nullish(),
})

export function signAgentPayload(secret: string, timestamp: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

export function verifyAgentSignature(input: {
  secret: string
  timestamp: string
  rawBody: string
  signature: string
  nowSeconds: number
}): 'ok' | 'bad_signature' | 'stale' {
  const sent = Number(input.timestamp)
  if (!Number.isFinite(sent)) return 'bad_signature'
  const age = input.nowSeconds - sent
  if (age > MAX_AGE_SECONDS || age < -MAX_FUTURE_SECONDS) return 'stale'
  const expected = Buffer.from(signAgentPayload(input.secret, input.timestamp, input.rawBody), 'hex')
  const received = Buffer.from(input.signature.replace(/^sha256=/, ''), 'hex')
  if (received.length !== expected.length) return 'bad_signature'
  return timingSafeEqual(received, expected) ? 'ok' : 'bad_signature'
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

export function agentWebhookRoutes(config: Config): Hono {
  const app = new Hono()
  app.post('/:boardId', async (c) => {
    const board = getBoard(c.req.param('boardId'))
    const agent = board?.settings.agent
    if (!board || !agent?.enabled) return c.json({ error: 'agent_not_configured' }, 404)
    const secret = agent.secretEnv ? process.env[agent.secretEnv] : undefined
    if (!secret) return c.json({ error: 'agent_secret_missing' }, 503)
    const rawBody = await c.req.text()
    const timestamp = readHeader(c.req.raw.headers, 'timestamp')
    const signature = readHeader(c.req.raw.headers, 'signature')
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
    const request = getRequest(requestId)
    if (!request || request.boardId !== board.id) return c.json({ status: 'ignored' }, 202)
    const text = (payload.answer ?? payload.text)?.trim()
    if (payload.event === 'answer.done' && !text) return c.json({ status: 'no_answer' }, 202)
    if (payload.messageId && !markFirstSeen(request.id, `answer:${payload.event}:${payload.messageId}`)) {
      return c.json({ status: 'duplicate' }, 202)
    }
    if (payload.event === 'answer.done') {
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
