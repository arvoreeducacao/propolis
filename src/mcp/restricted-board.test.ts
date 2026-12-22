import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { type ApiToken, issueApiToken, verifyApiToken } from '../domain/api-tokens.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { createRequest, getRequestOrThrow } from '../domain/requests.js'
import { authenticate } from './routes.js'
import {
  assignRequestTool,
  createRequestTool,
  findRequestByThreadTool,
  getRequestTool,
  listRequestsTool,
  updateStatusTool,
} from './tools.js'

const SERVICE = 'service-token-for-tests'
const person = (personId: string): ApiToken => ({
  id: `oauth:${personId}`,
  name: personId,
  personId,
  createdAt: new Date(0).toISOString(),
})

function tokenOf(boardId?: string): ApiToken {
  const issued = verifyApiToken(issueApiToken({ name: 'agent', boardId }).token)
  if (!issued) throw new Error('token missing')
  return issued
}

describe('restricted board over mcp', () => {
  let requestId: string
  let openId: string

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    process.env.MCP_SERVICE_TOKENS = SERVICE
    upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Team', email: 'ana@example.com' })
    upsertSlackPerson({ slackUserId: 'U2', name: 'Bruno Asker', email: 'bruno@example.com' })
    createBoard({
      id: 'people',
      name: 'People',
      prefix: 'GEN-',
      settings: { ...defaultSettings(), access: { members: ['slack:U1'] } },
    })
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
    requestId = createRequest({
      boardId: 'people',
      title: 'Private',
      requesterId: 'slack:U2',
      slack: { channel: 'C0000000009', threadTs: '1.1', source: 'channel' },
    }).id
    openId = createRequest({ boardId: 'tech', title: 'Open', requesterId: 'slack:U2' }).id
  })

  afterEach(() => {
    delete process.env.MCP_SERVICE_TOKENS
  })

  function refuses(token: ApiToken) {
    const refusal = /cannot access that board/
    expect(() => getRequestTool(token, { id: requestId })).toThrow(`request not found: ${requestId}`)
    expect(() => getRequestTool(token, { id: 'GEN-99' })).toThrow('request not found: GEN-99')
    expect(() => findRequestByThreadTool(token, { channel: 'C0000000009', thread_ts: '1.1' })).toThrow(
      'no request for thread C0000000009/1.1',
    )
    expect(() => updateStatusTool(token, { id: requestId, stage: 'done' })).toThrow('request not found')
    expect(() => listRequestsTool(token, { board: 'people' })).toThrow(refusal)
    expect(() => createRequestTool(token, { board: 'GEN-', title: 'x' })).toThrow(refusal)
    expect(JSON.stringify(listRequestsTool(token, {}))).not.toContain(requestId)
    expect(JSON.stringify(listRequestsTool(token, {}))).toContain(openId)
  }

  it('stays closed to a token for every board and to a person who is not a member', () => {
    refuses(tokenOf())
    refuses(person('slack:U2'))
  })

  it('stays closed to a service token, even when it names a member in the actor header', () => {
    const auth = authenticate(
      `Bearer ${SERVICE}`,
      new Headers({ 'x-propolis-actor-email': 'ana@example.com' }),
    )
    if (!auth) throw new Error('service token refused')
    expect(auth.actor?.personId).toBe('slack:U1')
    refuses(auth.token)
  })

  it('opens to a member and to a token issued for the board', () => {
    expect(getRequestTool(person('slack:U1'), { id: requestId })).toMatchObject({ title: 'Private' })
    expect(listRequestsTool(person('slack:U1'), {})).toMatchObject({ count: 2 })
    expect(listRequestsTool(tokenOf('people'), {})).toMatchObject({ count: 1 })
  })

  it('finds a board by its id or its prefix, with or without the dash', () => {
    const token = person('slack:U1')
    for (const board of ['people', 'GEN-', 'GEN', 'gen']) {
      expect(listRequestsTool(token, { board })).toMatchObject({ count: 1 })
    }
    expect(() => listRequestsTool(token, { board: 'GE' })).toThrow('unknown board: GE')
    expect(() => listRequestsTool(tokenOf(), { board: 'GEN' })).toThrow(/cannot access that board/)
  })

  it('gives a request only to a member', () => {
    const token = tokenOf('people')
    expect(() => assignRequestTool(token, { id: requestId, owner_slack_id: 'U2' })).toThrow(/not a member/)
    expect(() => updateStatusTool(token, { id: requestId, stage: 'doing', owner: 'U2' })).toThrow(
      /not a member/,
    )
    expect(getRequestOrThrow(requestId)).toMatchObject({ stage: 'new' })
    assignRequestTool(token, { id: requestId, owner_slack_id: 'U1' })
    expect(getRequestOrThrow(requestId).ownerId).toBe('slack:U1')
  })
})
