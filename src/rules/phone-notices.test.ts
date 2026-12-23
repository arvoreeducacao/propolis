import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { addInternalNote, addMessage, assignOwner, changeStage, createRequest } from '../domain/requests.js'
import type { BoardRules } from '../domain/types.js'
import type { PhoneNotice } from '../phone.js'
import { type PhoneNotices, phoneNotices } from './phone-notices.js'

const BASE = 'https://board.example.com/'
const RITA = 'slack:U0000000001'
const CAIO = 'slack:U0000000002'
const NO_EMAIL = 'slack:U0000000003'
const TUESDAY_NOON = '2026-03-10T12:00:00Z'
const TUESDAY_NIGHT = '2026-03-10T22:00:00Z'
const SATURDAY_NOON = '2026-03-14T12:00:00Z'
const WEDNESDAY_MORNING = '2026-03-11T08:00:00Z'

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('phone notices', () => {
  let sent: PhoneNotice[]
  let phone: PhoneNotices
  let clock: Date

  const summary = () => sent.map(({ to, title }) => `${to[0]}: ${title}`)
  const board = (rules: BoardRules = {}) =>
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: { ...defaultSettings(), rules: { ...defaultSettings().rules, timeZone: 'UTC', ...rules } },
    })
  const open = (title = 'Class report is empty') =>
    createRequest({ boardId: 'tech', title, requesterId: RITA })
  const answer = (requestId: string, voice: 'team' | 'requester' = 'team') =>
    addMessage({
      requestId,
      text: 'The student list of the school was wrong',
      voice,
      origin: 'board',
      actorId: voice === 'team' ? CAIO : RITA,
    })

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    sent = []
    clock = new Date(TUESDAY_NOON)
    phone = phoneNotices(BASE, (notice) => sent.push(notice))
    onRequestEvent((event) => phone.onEvent(event, clock))
    upsertSlackPerson({ slackUserId: 'U0000000001', name: 'Rita Alves', email: 'rita@example.com' })
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Caio Prado', email: 'caio@example.com' })
    upsertSlackPerson({ slackUserId: 'U0000000003', name: 'Lia Moura' })
  })

  it('tells the new owner, without the title or the names', async () => {
    board()
    const request = open()
    assignOwner({ requestId: request.id, ownerId: CAIO, actorId: RITA })
    await settle()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: ['caio@example.com'],
      title: 'Request REQ-1 is yours',
      url: 'https://board.example.com/r/REQ-1',
    })
    expect(sent[0]?.id).toMatch(/^REQ-1-assigned-\d+$/)
    expect(JSON.stringify(sent)).not.toMatch(/report|Rita|Caio/)
  })

  it('stays quiet for who took the request, for a person without e-mail and on a board that turns it off', async () => {
    board({ notifyOwnerOnAssign: false })
    const muted = open()
    assignOwner({ requestId: muted.id, ownerId: CAIO, actorId: RITA })
    createBoard({ id: 'other', name: 'Other', prefix: 'OTH-', settings: defaultSettings() })
    const taken = createRequest({ boardId: 'other', title: 'Taken', requesterId: RITA })
    assignOwner({ requestId: taken.id, ownerId: CAIO, actorId: CAIO })
    assignOwner({ requestId: taken.id, ownerId: NO_EMAIL, actorId: CAIO })
    await settle()
    expect(sent).toEqual([])
  })

  it('tells the requester once when an answer also makes the request wait for them', async () => {
    board()
    const request = open()
    answer(request.id)
    changeStage({ requestId: request.id, stage: 'waiting_requester', actorId: CAIO })
    await settle()
    expect(summary()).toEqual(['rita@example.com: Request REQ-1 has an answer'])
    clock = new Date('2026-03-10T12:05:00Z')
    answer(request.id)
    changeStage({ requestId: request.id, stage: 'done', actorId: CAIO })
    await settle()
    expect(summary().slice(1)).toEqual(['rita@example.com: Request REQ-1 was closed'])
    expect(JSON.stringify(sent)).not.toMatch(/student|school/)
  })

  it('tells the requester that a request waits for them when the answer came long before', async () => {
    board()
    const request = open()
    answer(request.id)
    await settle()
    clock = new Date('2026-03-10T13:00:00Z')
    changeStage({ requestId: request.id, stage: 'waiting_requester', actorId: CAIO })
    await settle()
    expect(summary().at(-1)).toBe('rita@example.com: Request REQ-1 waits for you')
  })

  it('hears a new answer again after the requester replies, and never their own acts', async () => {
    board()
    const request = open()
    answer(request.id)
    await settle()
    answer(request.id, 'requester')
    await settle()
    answer(request.id)
    await settle()
    expect(sent).toHaveLength(2)
    changeStage({ requestId: request.id, stage: 'done', actorId: RITA })
    addInternalNote(request.id, 'Only for the team')
    await settle()
    expect(sent).toHaveLength(2)
  })

  it('holds what happens at night and tells it once the working day starts', async () => {
    board()
    const request = open()
    clock = new Date(TUESDAY_NIGHT)
    answer(request.id)
    await settle()
    phone.releaseHeld(clock)
    expect(sent).toEqual([])
    phone.releaseHeld(new Date(WEDNESDAY_MORNING))
    phone.releaseHeld(new Date('2026-03-11T08:01:00Z'))
    expect(summary()).toEqual(['rita@example.com: Request REQ-1 has an answer'])
  })

  it('joins the held requests of a person in one notice and drops what they already answered', async () => {
    board({ workHours: { start: 10, end: 18 } })
    const [first, second, third] = [open('One'), open('Two'), open('Three')]
    clock = new Date(SATURDAY_NOON)
    for (const { id } of [first, second, third]) answer(id)
    assignOwner({ requestId: first.id, ownerId: CAIO, actorId: RITA })
    assignOwner({ requestId: first.id, ownerId: NO_EMAIL, actorId: RITA })
    await settle()
    phone.releaseHeld(new Date('2026-03-16T09:00:00Z'))
    expect(sent).toEqual([])
    phone.releaseHeld(new Date('2026-03-16T10:00:00Z'))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: ['rita@example.com'],
      title: '3 requests have news for you',
      url: 'https://board.example.com/mine',
    })
  })

  it('drops a held answer when the requester replied before the working day', async () => {
    board()
    const request = open()
    clock = new Date('2020-01-07T22:00:00Z')
    answer(request.id)
    await settle()
    answer(request.id, 'requester')
    await settle()
    phone.releaseHeld(new Date('2020-01-08T08:00:00Z'))
    expect(sent).toEqual([])
  })
})
