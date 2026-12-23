import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { database } from '../db/database.js'
import { openTestDatabase } from '../db/test-database.js'
import { requestApproval } from '../domain/approvals.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { addMessage, assignOwner, changeStage, createRequest } from '../domain/requests.js'
import type { Request } from '../domain/types.js'
import { autoCloseDay } from './decisions.js'
import { mineTurns, myTurnCount, turnOf } from './turns.js'

function request(patch: Partial<Request> = {}): Request {
  return {
    id: 'REQ-1',
    boardId: 'tech',
    number: 1,
    title: 'T',
    summary: '',
    description: '',
    stage: 'doing',
    priority: 'medium',
    fields: {},
    requesterId: 'slack:R',
    ownerId: 'slack:A',
    stageSince: '2026-03-02T10:00:00.000Z',
    createdAt: '2026-03-02T09:00:00.000Z',
    updatedAt: '2026-03-02T10:00:00.000Z',
    ...patch,
  }
}

const none = { pendingApprovers: [] }

describe('turnOf', () => {
  it('puts a pending approval for the owner first', () => {
    const turn = turnOf(request({ stage: 'waiting_requester' }), 'slack:A', { pendingApprovers: ['slack:A'] })
    expect(turn).toEqual({ group: 'yours', reason: 'approval' })
  })

  it('shows the agent while its run is open', () => {
    expect(turnOf(request(), 'slack:A', { ...none, agentWorkingSince: '2026-03-02T10:00:00.000Z' })).toEqual({
      group: 'agent',
    })
  })

  it('gives the turn back to the owner when the requester replies', () => {
    const replied = request({
      stage: 'waiting_requester',
      lastVoice: 'requester',
      lastVoiceAt: '2026-03-03T10:00:00.000Z',
    })
    expect(turnOf(replied, 'slack:A', none)).toEqual({ group: 'yours', reason: 'replied' })
  })

  it('waits on the requester after the team spoke', () => {
    const waiting = request({
      stage: 'waiting_requester',
      lastVoice: 'team',
      lastVoiceAt: '2026-03-03T10:00:00.000Z',
    })
    expect(turnOf(waiting, 'slack:A', none)).toEqual({ group: 'waiting' })
  })

  it('marks a handoff to the owner', () => {
    expect(turnOf(request(), 'slack:A', { ...none, handedOffTo: 'slack:A' })).toEqual({
      group: 'yours',
      reason: 'handoff',
    })
    expect(turnOf(request(), 'slack:A', none)).toEqual({ group: 'yours' })
  })

  it('asks the requester for a reply only when the team spoke last', () => {
    const waiting = request({ stage: 'waiting_requester', lastVoice: 'agent' })
    expect(turnOf(waiting, 'slack:R', none)).toEqual({ group: 'asked', reason: 'your_reply' })
    expect(turnOf(request(), 'slack:R', none)).toEqual({ group: 'asked' })
  })

  it('skips closed requests and strangers', () => {
    expect(turnOf(request({ stage: 'done' }), 'slack:A', none)).toBeUndefined()
    expect(turnOf(request(), 'slack:Z', none)).toBeUndefined()
  })
})

describe('autoCloseDay', () => {
  const window = { start: 9, end: 13 }
  const waiting = request({
    stage: 'waiting_requester',
    lastVoice: 'team',
    lastVoiceAt: '2026-03-02T15:00:00.000Z',
  })

  it('finds the business day the request closes on', () => {
    const base = { request: waiting, timeZone: 'UTC', afterBusinessDays: 3, window }
    expect(autoCloseDay({ ...base, now: new Date('2026-03-02T16:00:00Z') })).toBe('2026-03-05')
    expect(
      autoCloseDay({ ...base, now: new Date('2026-03-05T08:00:00Z'), warnedAt: '2026-03-04T10:00:00.000Z' }),
    ).toBe('2026-03-05')
  })

  it('skips the weekend', () => {
    const friday = request({
      stage: 'waiting_requester',
      lastVoice: 'agent',
      lastVoiceAt: '2026-03-06T15:00:00.000Z',
    })
    expect(
      autoCloseDay({
        request: friday,
        now: new Date('2026-03-06T16:00:00Z'),
        timeZone: 'UTC',
        afterBusinessDays: 1,
        window,
      }),
    ).toBe('2026-03-10')
  })

  it('returns nothing when the requester spoke last', () => {
    const replied = request({ stage: 'waiting_requester', lastVoice: 'requester' })
    expect(
      autoCloseDay({
        request: replied,
        now: new Date('2026-03-02T16:00:00Z'),
        timeZone: 'UTC',
        afterBusinessDays: 3,
        window,
      }),
    ).toBeUndefined()
  })
})

describe('mineTurns', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-02T15:00:00Z'))
    openTestDatabase()
    clearRequestEventListeners()
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: {
        ...defaultSettings(),
        rotation: [{ personId: 'slack:A' }],
        rules: { ...defaultSettings().rules, autoCloseAfterBusinessDays: 3, timeZone: 'UTC', nudgeAtHour: 9 },
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('splits the person requests by whose turn it is', () => {
    const handed = createRequest({ boardId: 'tech', title: 'Handed', requesterId: 'slack:R' })
    assignOwner({ requestId: handed.id, ownerId: 'slack:A', origin: 'agent', reason: 'handoff' })
    const waiting = createRequest({
      boardId: 'tech',
      title: 'Waiting',
      requesterId: 'slack:R',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: waiting.id, stage: 'waiting_requester' })
    addMessage({ requestId: waiting.id, text: 'Which school?', voice: 'team', origin: 'board' })
    const approval = createRequest({
      boardId: 'tech',
      title: 'Approve',
      requesterId: 'slack:R',
      ownerId: 'slack:A',
    })
    requestApproval({ requestId: approval.id, title: 'Delete rows', text: 'ok?', requestedBy: 'agent' })
    const working = createRequest({
      boardId: 'tech',
      title: 'Working',
      requesterId: 'slack:R',
      ownerId: 'slack:A',
    })
    database()
      .prepare(
        `INSERT INTO deliveries (id, request_id, event, endpoint, status, attempts, created_at, updated_at)
         VALUES ('d1', ?, 'request.commented', 'agent', 'delivered', 1, ?, ?)`,
      )
      .run(working.id, new Date().toISOString(), new Date().toISOString())
    const asked = createRequest({
      boardId: 'tech',
      title: 'Mine',
      requesterId: 'slack:A',
      ownerId: 'slack:B',
    })
    changeStage({ requestId: asked.id, stage: 'waiting_requester' })
    addMessage({ requestId: asked.id, text: 'Which class?', voice: 'agent', origin: 'agent' })

    const turns = mineTurns('slack:A')
    expect(turns.yours.map((item) => [item.request.id, item.reason]).sort()).toEqual(
      [
        [handed.id, 'handoff'],
        [approval.id, 'approval'],
      ].sort(),
    )
    expect(turns.waiting.map((item) => [item.request.id, item.closesOn])).toEqual([
      [waiting.id, '2026-03-05'],
    ])
    expect(turns.agent.map((item) => item.request.id)).toEqual([working.id])
    expect(turns.asked.map((item) => [item.request.id, item.reason, item.closesOn])).toEqual([
      [asked.id, 'your_reply', '2026-03-05'],
    ])
    expect(myTurnCount(turns)).toBe(3)
  })

  it('leaves an approval behind once the team answered and waits on the requester', () => {
    const settled = createRequest({
      boardId: 'tech',
      title: 'Applied outside the card',
      requesterId: 'slack:R',
      ownerId: 'slack:A',
    })
    requestApproval({ requestId: settled.id, title: 'Delete rows', text: 'ok?', requestedBy: 'agent' })
    vi.setSystemTime(new Date('2026-03-02T15:01:00Z'))
    addMessage({ requestId: settled.id, text: 'I asked for the approval', voice: 'agent', origin: 'agent' })
    changeStage({ requestId: settled.id, stage: 'waiting_requester' })
    expect(mineTurns('slack:A').yours.map((item) => item.reason)).toEqual(['approval'])

    vi.setSystemTime(new Date('2026-03-02T15:30:00Z'))
    addMessage({ requestId: settled.id, text: 'It is done', voice: 'team', origin: 'board' })
    const turns = mineTurns('slack:A')
    expect(turns.yours).toEqual([])
    expect(turns.waiting.map((item) => item.request.id)).toEqual([settled.id])

    vi.setSystemTime(new Date('2026-03-02T16:00:00Z'))
    requestApproval({ requestId: settled.id, title: 'One more row', text: 'ok?', requestedBy: 'agent' })
    expect(mineTurns('slack:A').yours.map((item) => item.reason)).toEqual(['approval'])
  })

  it('ends the agent run when the agent answers', () => {
    const working = createRequest({
      boardId: 'tech',
      title: 'Working',
      requesterId: 'slack:R',
      ownerId: 'slack:A',
    })
    database()
      .prepare(
        `INSERT INTO deliveries (id, request_id, event, endpoint, status, attempts, created_at, updated_at)
         VALUES ('d1', ?, 'request.commented', 'agent', 'delivered', 1, ?, ?)`,
      )
      .run(working.id, new Date().toISOString(), new Date().toISOString())
    vi.setSystemTime(new Date('2026-03-02T15:02:00Z'))
    addMessage({ requestId: working.id, text: 'Done', voice: 'agent', origin: 'agent' })
    expect(mineTurns('slack:A').agent).toEqual([])
  })
})
