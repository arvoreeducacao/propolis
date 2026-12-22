import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { findRequestBySlackThread, listActivities } from '../domain/requests.js'
import type { PostInput, SlackApi } from './api.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'
import {
  RELAY_SIGNATURE_HEADER,
  RELAY_TIMESTAMP_HEADER,
  relaySignature,
  setRelayedMessageHandler,
  slackRelayRoutes,
  verifyRelay,
} from './relay.js'

const NOW = 1_800_000_000_000
const SECRET = 'relay-secret-for-tests'

function signed(body: string, secret = SECRET, timestamp = String(NOW / 1000)) {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [RELAY_TIMESTAMP_HEADER]: timestamp,
      [RELAY_SIGNATURE_HEADER]: relaySignature(secret, timestamp, body),
    },
    body,
  }
}

function dm(event: Record<string, unknown>) {
  return JSON.stringify({ type: 'event_callback', event: { type: 'message', channel_type: 'im', ...event } })
}

describe('slack relay', () => {
  const posts: PostInput[] = []
  const api: SlackApi = {
    async postMessage(input) {
      posts.push(input)
      return `9100.${posts.length}`
    },
    async openDirectMessage(userId) {
      return `D-${userId}`
    },
    async fetchProfile(userId) {
      return { name: `User ${userId}`, email: `${userId.toLowerCase()}@example.com` }
    },
  }

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    posts.length = 0
    process.env.PROPOLIS_SLACK_TEST_IT_BOT_TOKEN = 'xoxb-it-board'
    process.env.PROPOLIS_SLACK_TEST_IT_RELAY_SECRET = SECRET
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'PED-',
      settings: { inputs: { slackDirectMessages: true } } as never,
    })
    createBoard({
      id: 'ti',
      name: 'TI',
      prefix: 'TI-',
      settings: {
        inputs: {
          slackDirectMessages: true,
          slackApp: { botTokenEnv: 'PROPOLIS_SLACK_TEST_IT_BOT_TOKEN', relaySecretEnv: 'PROPOLIS_SLACK_TEST_IT_RELAY_SECRET' },
        },
      } as never,
    })
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com',
      messages: messagesFor('en'),
    })
    setRelayedMessageHandler(handlers.onRelayedMessage)
  })

  afterEach(() => {
    setRelayedMessageHandler(undefined)
    delete process.env.PROPOLIS_SLACK_TEST_IT_BOT_TOKEN
    delete process.env.PROPOLIS_SLACK_TEST_IT_RELAY_SECRET
  })

  it('verifies the signature and the age', () => {
    const body = '{"a":1}'
    const timestamp = String(NOW / 1000)
    const signature = relaySignature(SECRET, timestamp, body)
    expect(verifyRelay({ secret: SECRET, timestamp, signature, body, nowSeconds: NOW / 1000 })).toBe(true)
    expect(verifyRelay({ secret: 'other', timestamp, signature, body, nowSeconds: NOW / 1000 })).toBe(false)
    expect(
      verifyRelay({ secret: SECRET, timestamp, signature, body: '{"a":2}', nowSeconds: NOW / 1000 }),
    ).toBe(false)
    expect(verifyRelay({ secret: SECRET, timestamp, signature, body, nowSeconds: NOW / 1000 + 600 })).toBe(
      false,
    )
  })

  it('opens a request on the relayed board and answers with that board app', async () => {
    const routes = slackRelayRoutes(() => NOW)
    const response = await routes.request(
      '/ti',
      signed(dm({ channel: 'D0IT00001', user: 'U0PERSON1', ts: '200.1', text: 'My VPN does not connect' })),
    )
    expect(response.status).toBe(200)
    const request = findRequestBySlackThread('D0IT00001', '200.1')
    expect(request?.boardId).toBe('ti')
    expect(request?.id).toBe('TI-1')
    expect(posts[0]?.token).toBe('xoxb-it-board')
    expect(posts[0]?.channel).toBe('D0IT00001')
  })

  it('adds thread replies to the same request', async () => {
    const routes = slackRelayRoutes(() => NOW)
    await routes.request(
      '/ti',
      signed(dm({ channel: 'D0IT00001', user: 'U0PERSON1', ts: '200.1', text: 'VPN' })),
    )
    await routes.request(
      '/ti',
      signed(
        dm({ channel: 'D0IT00001', user: 'U0PERSON1', ts: '200.2', thread_ts: '200.1', text: 'still down' }),
      ),
    )
    await routes.request(
      '/ti',
      signed(
        dm({
          channel: 'D0IT00001',
          user: 'U0PERSON1',
          bot_id: 'B0APP0001',
          ts: '200.3',
          thread_ts: '200.1',
          text: 'sent from an app',
        }),
      ),
    )
    const request = findRequestBySlackThread('D0IT00001', '200.1')
    const texts = listActivities(request?.id as string).map((activity) => activity.data.text)
    expect(texts).toContain('still down')
    expect(texts).toContain('sent from an app')
  })

  it('refuses a bad signature and boards without their own app', async () => {
    const routes = slackRelayRoutes(() => NOW)
    const body = dm({ channel: 'D0IT00001', user: 'U0PERSON1', ts: '200.1', text: 'VPN' })
    expect((await routes.request('/ti', signed(body, 'wrong'))).status).toBe(401)
    expect((await routes.request('/tech', signed(body))).status).toBe(404)
    expect((await routes.request('/nope', signed(body))).status).toBe(404)
    expect(findRequestBySlackThread('D0IT00001', '200.1')).toBeUndefined()
  })

  it('ignores bot messages', async () => {
    const routes = slackRelayRoutes(() => NOW)
    await routes.request(
      '/ti',
      signed(dm({ channel: 'D0IT00001', user: 'U0BOT0001', bot_id: 'B0001', ts: '200.1', text: 'hi' })),
    )
    expect(findRequestBySlackThread('D0IT00001', '200.1')).toBeUndefined()
  })

  it('keeps direct messages of the main app off boards with their own app', async () => {
    const handlers = createHandlers({
      api,
      baseUrl: 'https://propolis.example.com',
      messages: messagesFor('en'),
    })
    await handlers.onMessage({
      channel: 'D0MAIN001',
      channel_type: 'im',
      user: 'U0PERSON1',
      ts: '300.1',
      text: 'bug',
    })
    expect(findRequestBySlackThread('D0MAIN001', '300.1')?.boardId).toBe('tech')
  })
})
