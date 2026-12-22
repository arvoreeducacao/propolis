import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { addInternalNote, addMessage, createRequest } from '../domain/requests.js'
import type { BoardSettings, Voice } from '../domain/types.js'
import { type Notifier, setNotifier } from '../notify.js'
import { boardSettingsSchema } from '../server/schemas.js'
import { resetAnswerDebounce } from './notices.js'
import { startRules } from './scheduler.js'

const REQUESTER = 'slack:U0000000001'
const ATTENDANT = 'slack:U0000000002'

function settings(rules: Partial<BoardSettings['rules']> = {}): BoardSettings {
  const base = defaultSettings()
  return {
    ...base,
    access: { members: [ATTENDANT] },
    rules: { ...base.rules, notifyOwnerOnReply: false, ...rules },
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('answer notice to the requester', () => {
  const dms: { personId: string; text: string }[] = []
  const elsewhere: string[] = []
  let stop = () => {}

  const notifier: Notifier = {
    async sendDirectMessage(personId, text) {
      dms.push({ personId, text })
    },
    async postToRequestThread(_requestId, text) {
      elsewhere.push(text)
    },
    async postToChannel({ text }) {
      elsewhere.push(text)
      return undefined
    },
    async threadLink() {
      return 'https://slack.example.com/private-thread'
    },
  }

  function openRequest(rules?: Partial<BoardSettings['rules']>): string {
    createBoard({ id: 'people', name: 'People', prefix: 'PPL-', settings: settings(rules) })
    return createRequest({
      boardId: 'people',
      title: 'Secret title',
      description: 'Secret description',
      requesterId: REQUESTER,
    }).id
  }

  async function write(requestId: string, voice: Voice, actorId?: string): Promise<void> {
    addMessage({ requestId, text: 'Secret answer', voice, actorId, origin: 'board' })
    await settle()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T14:00:00Z'))
    vi.stubEnv('LOCALE', 'en')
    openTestDatabase()
    clearRequestEventListeners()
    resetAnswerDebounce()
    dms.length = 0
    elsewhere.length = 0
    setNotifier(notifier)
    upsertSlackPerson({ slackUserId: 'U0000000001', name: 'Rita Alves' })
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Caio Prado' })
    stop = startRules({ baseUrl: 'https://board.example.com/' } as never)
  })

  afterEach(() => {
    stop()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('is off unless the board turns it on', async () => {
    const id = openRequest()
    await write(id, 'team', ATTENDANT)
    expect(defaultSettings().rules.notifyRequesterOnReply).toBeUndefined()
    expect(dms).toEqual([])
  })

  it.each([
    ['en', 'There is an answer to your request PPL-1. <https://board.example.com/r/PPL-1|Open the request>'],
    ['pt-BR', 'Seu pedido PPL-1 tem resposta. <https://board.example.com/r/PPL-1|Abrir o pedido>'],
  ])('sends only the number and the link in %s', async (locale, text) => {
    vi.stubEnv('LOCALE', locale)
    const id = openRequest({ notifyRequesterOnReply: true })
    await write(id, 'team', ATTENDANT)
    expect(dms).toEqual([{ personId: REQUESTER, text }])
    expect(elsewhere).toEqual([])
  })

  it('tells about an answer of the agent', async () => {
    await write(openRequest({ notifyRequesterOnReply: true }), 'agent')
    expect(dms.map((dm) => dm.personId)).toEqual([REQUESTER])
  })

  it('stays quiet for the words of the requester and for an internal note', async () => {
    const id = openRequest({ notifyRequesterOnReply: true })
    await write(id, 'requester', REQUESTER)
    await write(id, 'team', REQUESTER)
    addInternalNote(id, 'Secret note', ATTENDANT)
    await settle()
    expect(dms).toEqual([])
  })

  it('joins answers in a row and tells again after the pause', async () => {
    const id = openRequest({ notifyRequesterOnReply: true })
    await write(id, 'team', ATTENDANT)
    vi.setSystemTime(new Date('2026-03-02T14:09:00Z'))
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(1)
    vi.setSystemTime(new Date('2026-03-02T14:10:00Z'))
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(2)
  })

  it('tells about the next answer at once when the requester replied in between', async () => {
    const id = openRequest({ notifyRequesterOnReply: true })
    await write(id, 'team', ATTENDANT)
    await write(id, 'requester', REQUESTER)
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(2)
  })

  it('survives the validation of the settings', () => {
    const parsed = boardSettingsSchema.parse(settings({ notifyRequesterOnReply: true }))
    expect(parsed.rules.notifyRequesterOnReply).toBe(true)
  })
})
