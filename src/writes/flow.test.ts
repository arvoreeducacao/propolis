import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { changeStage, createRequest, listActivities } from '../domain/requests.js'
import type { BoardWrites, RequestEvent } from '../domain/types.js'
import { setNotifier } from '../notify.js'
import { WRITE_PROPOSAL_LIFETIME_MS } from './calls.js'
import { clickWrites, proposeWrites, RUNNING_LIMIT_MS, sweepWriteProposals } from './flow.js'
import { claimWriteProposal, createWriteProposal, getWriteProposal, type WriteProposal } from './proposals.js'

const REQUESTER = 'U0000000001'
const OPERATOR = 'U0000000002'
const OUTSIDER = 'U0000000003'
const KEY_ENV = 'PROPOLIS_WRITES_TEST_KEY'

const writes: BoardWrites = {
  enabled: true,
  name: 'OMS',
  baseUrl: 'http://backend.test:3001',
  pathPrefix: '/api/admin/orders/',
  keyEnv: KEY_ENV,
  keyHeader: 'x-service-key',
  actorEmailHeader: 'x-actor-email',
  forbidden: [{ method: 'DELETE', path: '/api/admin/orders/orders/:id', reason: 'cancel it instead' }],
}

const swap = {
  method: 'PUT' as const,
  path: '/api/admin/orders/purchases/125/items',
  body: { items: [{ omsSkuId: 552, from: 0, to: 10 }] },
}
const deactivate = { method: 'DELETE' as const, path: '/api/admin/orders/skus/869' }

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

function fakeApi(statuses: number[]) {
  const sent: Sent[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({
      url,
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: init.body as string | undefined,
    })
    const status = statuses[sent.length - 1] ?? 200
    const payload = status < 300 ? { ok: true } : { message: 'from does not match the current quantity' }
    return new Response(JSON.stringify(payload), { status })
  }) as unknown as typeof fetch
  return { sent, fetchImpl }
}

describe('writes flow', () => {
  let shown: WriteProposal[]
  let refreshed: WriteProposal[]
  let events: RequestEvent[]
  let requestId: string

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    process.env.WRITES_ALLOWED_HOSTS = 'backend.test'
    process.env[KEY_ENV] = 'service-key'
    shown = []
    refreshed = []
    events = []
    setNotifier({
      async sendDirectMessage() {},
      async postToRequestThread() {},
      async postToChannel() {
        return undefined
      },
      async threadLink() {
        return undefined
      },
      async showWriteProposal(proposal) {
        shown.push(proposal)
        return { channel: 'C0OMS', ts: `${shown.length}.5` }
      },
      async refreshWriteProposal(proposal) {
        refreshed.push(proposal)
      },
    })
    onRequestEvent((event) => {
      if (event.name === 'request.writes_settled') events.push(event)
    })
    upsertSlackPerson({ slackUserId: REQUESTER, name: 'Ana', email: 'ana@example.com' })
    upsertSlackPerson({ slackUserId: OPERATOR, name: 'Bruno' })
    createBoard({
      id: 'oms',
      name: 'OMS',
      prefix: 'OMS-',
      settings: {
        ...defaultSettings(),
        writes,
        agent: {
          enabled: true,
          name: 'Orders agent',
          endpoint: 'http://agent.internal/v1',
          replyRules: { linkOrigins: ['https://app.example.com'] },
        },
        rules: { operators: [`slack:${OPERATOR}`], timeZone: 'America/Sao_Paulo' },
      },
    })
    requestId = createRequest({
      boardId: 'oms',
      title: 'Swap the book of the kit',
      requesterId: `slack:${REQUESTER}`,
      slack: { channel: 'C0OMS', threadTs: '100.1', source: 'channel' },
    }).id
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.WRITES_ALLOWED_HOSTS
    delete process.env[KEY_ENV]
  })

  function propose(calls = [swap, deactivate], now?: Date) {
    return proposeWrites({
      requestId,
      label: 'Swap SKU 869 for 552 on purchase 125 and turn 869 off',
      calls,
      proposedBy: 'orders-agent',
      now,
    })
  }

  it('posts a pending card in the thread and records the proposal on the request', async () => {
    const proposal = await propose()
    expect(proposal.status).toBe('pending')
    expect(proposal.card).toEqual({ channel: 'C0OMS', ts: '1.5' })
    expect(proposal.requesterId).toBe(`slack:${REQUESTER}`)
    expect(Date.parse(proposal.expiresAt) - Date.parse(proposal.createdAt)).toBe(WRITE_PROPOSAL_LIFETIME_MS)
    const recorded = listActivities(requestId).find((activity) => activity.kind === 'writes_proposed')
    expect(recorded?.data).toMatchObject({
      proposalId: proposal.id,
      calls: [{ method: 'PUT' }, { method: 'DELETE' }],
    })
  })

  it('replaces a pending card with a newer one on the same request', async () => {
    const first = await propose()
    const second = await propose([swap])
    expect(getWriteProposal(first.id)?.status).toBe('superseded')
    expect(getWriteProposal(second.id)?.status).toBe('pending')
    expect(refreshed.map((proposal) => proposal.id)).toEqual([first.id])
    expect(events).toHaveLength(0)
  })

  it('refuses forbidden calls, links outside the board and requests without a thread or writes', async () => {
    await expect(propose([{ method: 'DELETE', path: '/api/admin/orders/orders/343' }])).rejects.toThrow(
      /cancel it instead/,
    )
    await expect(
      proposeWrites({ requestId, label: 'Veja https://evil.example.com', calls: [swap], proposedBy: 'x' }),
    ).rejects.toThrow(/links outside/)
    await expect(
      proposeWrites({ requestId, label: 'x'.repeat(301), calls: [swap], proposedBy: 'x' }),
    ).rejects.toThrow(/longer than 300/)
    const silent = createRequest({ boardId: 'oms', title: 'No thread', requesterId: `slack:${REQUESTER}` })
    await expect(
      proposeWrites({ requestId: silent.id, label: 'x', calls: [swap], proposedBy: 'x' }),
    ).rejects.toThrow(/no Slack thread/)
    delete process.env[KEY_ENV]
    await expect(propose()).rejects.toThrow(/PROPOLIS_WRITES_TEST_KEY is not set/)
    expect(shown).toHaveLength(0)
  })

  it('cancels the proposal when the card cannot be posted', async () => {
    setNotifier({
      async sendDirectMessage() {},
      async postToRequestThread() {},
      async postToChannel() {
        return undefined
      },
      async threadLink() {
        return undefined
      },
      async showWriteProposal() {
        throw new Error('channel_not_found')
      },
    })
    await expect(propose()).rejects.toThrow(/could not be posted/)
  })

  it('runs the calls in order in the name of the requester who confirmed and wakes the agent', async () => {
    const proposal = await propose()
    const api = fakeApi([200, 200])
    const result = await clickWrites(
      { proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' },
      { emailOf: async () => 'Ana@Example.com', fetchImpl: api.fetchImpl },
    )
    expect(result).toBe('ran')
    expect(api.sent.map((call) => `${call.method} ${call.url}`)).toEqual([
      'PUT http://backend.test:3001/api/admin/orders/purchases/125/items',
      'DELETE http://backend.test:3001/api/admin/orders/skus/869',
    ])
    expect(api.sent[0]?.headers).toMatchObject({
      'x-service-key': 'service-key',
      'x-actor-email': 'ana@example.com',
      'content-type': 'application/json',
    })
    expect(JSON.parse(api.sent[0]?.body ?? '{}')).toEqual(swap.body)
    expect(api.sent[1]?.body).toBeUndefined()
    const done = getWriteProposal(proposal.id)
    expect(done).toMatchObject({
      status: 'done',
      decidedBy: `slack:${REQUESTER}`,
      actorEmail: 'ana@example.com',
    })
    expect(refreshed.map((item) => item.status)).toEqual(['running', 'done'])
    expect(events).toHaveLength(1)
    expect(events[0]?.name).toBe('request.writes_settled')
    expect(events[0]?.activity?.data).toMatchObject({
      status: 'done',
      calls: [
        { method: 'PUT', ok: true, status: 200 },
        { method: 'DELETE', ok: true, status: 200 },
      ],
    })
  })

  it('stops at the first refused call and tells which ones did not run', async () => {
    const proposal = await propose()
    const api = fakeApi([409])
    await clickWrites(
      { proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' },
      { emailOf: async () => 'ana@example.com', fetchImpl: api.fetchImpl },
    )
    expect(api.sent).toHaveLength(1)
    expect(getWriteProposal(proposal.id)?.status).toBe('failed')
    expect(events[0]?.activity?.data.calls).toEqual([
      {
        method: 'PUT',
        path: swap.path,
        ok: false,
        status: 409,
        message: 'from does not match the current quantity',
      },
      { method: 'DELETE', path: deactivate.path, ran: false },
    ])
  })

  it('lets only the requester confirm and the requester or an operator cancel', async () => {
    const proposal = await propose()
    const api = fakeApi([])
    const deps = { emailOf: async () => 'someone@example.com', fetchImpl: api.fetchImpl }
    expect(
      await clickWrites({ proposalId: proposal.id, slackUserId: OPERATOR, decision: 'confirm' }, deps),
    ).toBe('only_requester')
    expect(
      await clickWrites({ proposalId: proposal.id, slackUserId: OUTSIDER, decision: 'cancel' }, deps),
    ).toBe('only_requester_or_operator')
    expect(
      await clickWrites({ proposalId: proposal.id, slackUserId: OPERATOR, decision: 'cancel' }, deps),
    ).toBe('cancelled')
    expect(getWriteProposal(proposal.id)).toMatchObject({
      status: 'cancelled',
      decidedBy: `slack:${OPERATOR}`,
    })
    expect(
      await clickWrites({ proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' }, deps),
    ).toBe('not_pending')
    expect(api.sent).toHaveLength(0)
    expect(events).toHaveLength(0)
    expect(
      listActivities(requestId).find((activity) => activity.kind === 'writes_settled')?.data.status,
    ).toBe('cancelled')
  })

  it('refuses without an e-mail and falls back to the e-mail Propolis already has', async () => {
    upsertSlackPerson({ slackUserId: OUTSIDER, name: 'No e-mail' })
    const other = createRequest({
      boardId: 'oms',
      title: 'Another',
      requesterId: `slack:${OUTSIDER}`,
      slack: { channel: 'C0OMS', threadTs: '200.1', source: 'channel' },
    })
    const withoutEmail = await proposeWrites({
      requestId: other.id,
      label: 'x',
      calls: [swap],
      proposedBy: 'x',
    })
    const api = fakeApi([200])
    expect(
      await clickWrites(
        { proposalId: withoutEmail.id, slackUserId: OUTSIDER, decision: 'confirm' },
        { emailOf: async () => undefined, fetchImpl: api.fetchImpl },
      ),
    ).toBe('no_email')
    expect(getWriteProposal(withoutEmail.id)?.status).toBe('pending')
    const proposal = await propose([swap])
    await clickWrites(
      { proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' },
      { emailOf: async () => undefined, fetchImpl: api.fetchImpl },
    )
    expect(api.sent[0]?.headers['x-actor-email']).toBe('ana@example.com')
  })

  it('answers writes off when the board stops writing after the card went out', async () => {
    const proposal = await propose()
    delete process.env.WRITES_ALLOWED_HOSTS
    expect(
      await clickWrites(
        { proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' },
        { emailOf: async () => 'ana@example.com' },
      ),
    ).toBe('writes_off')
    expect(getWriteProposal(proposal.id)?.status).toBe('pending')
  })

  it('runs a card only once when the requester clicks twice', async () => {
    const proposal = await propose([swap])
    const api = fakeApi([200, 200])
    const deps = { emailOf: async () => 'ana@example.com', fetchImpl: api.fetchImpl }
    const results = await Promise.all([
      clickWrites({ proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' }, deps),
      clickWrites({ proposalId: proposal.id, slackUserId: REQUESTER, decision: 'confirm' }, deps),
    ])
    expect(results.sort()).toEqual(['not_pending', 'ran'])
    expect(api.sent).toHaveLength(1)
  })

  it('expires a card after 24 hours, on click and on the sweep', async () => {
    const start = new Date('2026-12-16T12:00:00Z')
    const late = new Date(start.getTime() + WRITE_PROPOSAL_LIFETIME_MS)
    const clicked = await propose([swap], start)
    const swept = await proposeWrites({
      requestId: createRequest({
        boardId: 'oms',
        title: 'Another',
        requesterId: `slack:${REQUESTER}`,
        slack: { channel: 'C0OMS', threadTs: '300.1', source: 'channel' },
      }).id,
      label: 'x',
      calls: [swap],
      proposedBy: 'x',
      now: start,
    })
    expect(
      await clickWrites(
        { proposalId: clicked.id, slackUserId: REQUESTER, decision: 'confirm' },
        { emailOf: async () => 'ana@example.com', now: () => late },
      ),
    ).toBe('not_pending')
    expect(getWriteProposal(clicked.id)?.status).toBe('expired')
    expect(await sweepWriteProposals(late)).toBe(1)
    expect(getWriteProposal(swept.id)?.status).toBe('expired')
    expect(events).toHaveLength(0)
  })

  it('marks a run cut by a restart as interrupted and wakes the agent', async () => {
    const start = new Date('2026-12-16T12:00:00Z')
    const proposal = await propose([swap], start)
    claimWriteProposal(proposal.id, 'pending', 'running', {
      decidedBy: `slack:${REQUESTER}`,
      actorEmail: 'ana@example.com',
      at: start,
    })
    expect(await sweepWriteProposals(new Date(start.getTime() + RUNNING_LIMIT_MS - 1000))).toBe(0)
    expect(await sweepWriteProposals(new Date(start.getTime() + RUNNING_LIMIT_MS))).toBe(1)
    expect(getWriteProposal(proposal.id)?.status).toBe('interrupted')
    expect(events.map((event) => event.name)).toEqual(['request.writes_settled'])
    const settled = listActivities(requestId).find((activity) => activity.kind === 'writes_settled')
    expect(settled?.data.calls).toEqual([{ method: 'PUT', path: swap.path, ran: 'unknown' }])
  })

  it('does not run an older card while a newer one is waiting on the same request', async () => {
    const start = new Date('2026-12-16T12:00:00Z')
    const older = await propose([swap], start)
    createWriteProposal({
      requestId,
      label: 'Newer change',
      calls: [swap],
      proposedBy: 'orders-agent',
      requesterId: `slack:${REQUESTER}`,
      now: new Date(start.getTime() + 1000),
    })
    const api = fakeApi([200])
    expect(
      await clickWrites(
        { proposalId: older.id, slackUserId: REQUESTER, decision: 'confirm' },
        { emailOf: async () => 'ana@example.com', fetchImpl: api.fetchImpl, now: () => start },
      ),
    ).toBe('not_pending')
    expect(api.sent).toHaveLength(0)
    expect(getWriteProposal(older.id)?.status).toBe('pending')
  })

  it('refuses a closed request', async () => {
    changeStage({ requestId, stage: 'done', resolution: 'resolved' })
    await expect(propose()).rejects.toThrow(/closed/)
  })
})
