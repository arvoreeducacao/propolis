import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { getBoard } from '../domain/boards.js'
import { boardRelaySecret } from './board-app.js'
import type { SlackMessageEvent } from './text.js'

export const RELAY_TIMESTAMP_HEADER = 'x-relay-timestamp'
export const RELAY_SIGNATURE_HEADER = 'x-relay-signature'

const MAX_AGE_SECONDS = 300
const MAX_FUTURE_SECONDS = 60
const MAX_BODY_BYTES = 256 * 1024

export type RelayedMessageHandler = (boardId: string, event: SlackMessageEvent) => Promise<void>

let handler: RelayedMessageHandler | undefined

export function setRelayedMessageHandler(next: RelayedMessageHandler | undefined): void {
  handler = next
}

export function relaySignature(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`v1:${timestamp}:${body}`).digest('hex')}`
}

export function verifyRelay(input: {
  secret: string
  timestamp: string | undefined
  signature: string | undefined
  body: string
  nowSeconds: number
}): boolean {
  if (!input.timestamp || !input.signature) return false
  const sent = Number(input.timestamp)
  if (!Number.isInteger(sent)) return false
  const age = input.nowSeconds - sent
  if (age > MAX_AGE_SECONDS || age < -MAX_FUTURE_SECONDS) return false
  const expected = Buffer.from(relaySignature(input.secret, input.timestamp, input.body))
  const received = Buffer.from(input.signature)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

function relayedEvent(body: string): SlackMessageEvent | undefined {
  try {
    const parsed = JSON.parse(body) as { event?: SlackMessageEvent & { type?: string } }
    const event = parsed.event
    if (!event || event.type !== 'message' || event.channel_type !== 'im') return undefined
    if (typeof event.channel !== 'string' || typeof event.ts !== 'string') return undefined
    return event
  } catch {
    return undefined
  }
}

export function slackRelayRoutes(now: () => number = Date.now): Hono {
  const routes = new Hono()
  routes.post('/:boardId', async (c) => {
    const boardId = c.req.param('boardId')
    const secret = getBoard(boardId) ? boardRelaySecret(boardId) : undefined
    if (!secret) return c.json({ error: 'not_found' }, 404)
    const body = await c.req.text()
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return c.json({ error: 'too_large' }, 413)
    const valid = verifyRelay({
      secret,
      timestamp: c.req.header(RELAY_TIMESTAMP_HEADER),
      signature: c.req.header(RELAY_SIGNATURE_HEADER),
      body,
      nowSeconds: Math.floor(now() / 1000),
    })
    if (!valid) return c.json({ error: 'unauthorized' }, 401)
    const event = relayedEvent(body)
    if (!event) return c.json({ ok: true, ignored: true })
    if (!handler) return c.json({ error: 'unavailable' }, 503)
    await handler(boardId, event)
    return c.json({ ok: true })
  })
  return routes
}
