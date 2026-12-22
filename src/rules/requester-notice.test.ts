import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { addInternalNote, addMessage, changeStage, createRequest } from '../domain/requests.js'
import type { BoardSettings, Resolution, Voice } from '../domain/types.js'
import { type Notifier, setNotifier } from '../notify.js'
import { boardSettingsSchema } from '../server/schemas.js'
import { resetRequesterNotices } from './notices.js'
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

describe('notices to the requester', () => {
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

  async function close(requestId: string, actorId?: string, resolution?: Resolution): Promise<void> {
    changeStage({ requestId, stage: 'done', actorId, resolution })
    await settle()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T14:00:00Z'))
    vi.stubEnv('LOCALE', 'en')
    openTestDatabase()
    clearRequestEventListeners()
    resetRequesterNotices()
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
    expect(defaultSettings().rules.notifyRequester).toBeUndefined()
    expect(dms).toEqual([])
  })

  it.each([
    ['en', 'There is an answer to your request PPL-1. <https://board.example.com/r/PPL-1|Open the request>'],
    ['pt-BR', 'Seu pedido PPL-1 tem resposta. <https://board.example.com/r/PPL-1|Abrir o pedido>'],
  ])('sends only the number and the link in %s', async (locale, text) => {
    vi.stubEnv('LOCALE', locale)
    const id = openRequest({ notifyRequester: true })
    await write(id, 'team', ATTENDANT)
    expect(dms).toEqual([{ personId: REQUESTER, text }])
    expect(elsewhere).toEqual([])
  })

  it('tells about an answer of the agent', async () => {
    await write(openRequest({ notifyRequester: true }), 'agent')
    expect(dms.map((dm) => dm.personId)).toEqual([REQUESTER])
  })

  it('stays quiet for the words of the requester and for an internal note', async () => {
    const id = openRequest({ notifyRequester: true })
    await write(id, 'requester', REQUESTER)
    await write(id, 'team', REQUESTER)
    addInternalNote(id, 'Secret note', ATTENDANT)
    await settle()
    expect(dms).toEqual([])
  })

  it('joins answers in a row and tells again after the pause', async () => {
    const id = openRequest({ notifyRequester: true })
    await write(id, 'team', ATTENDANT)
    vi.setSystemTime(new Date('2026-03-02T14:09:00Z'))
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(1)
    vi.setSystemTime(new Date('2026-03-02T14:10:00Z'))
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(2)
  })

  it('tells about the next answer at once when the requester replied in between', async () => {
    const id = openRequest({ notifyRequester: true })
    await write(id, 'team', ATTENDANT)
    await write(id, 'requester', REQUESTER)
    await write(id, 'team', ATTENDANT)
    expect(dms).toHaveLength(2)
  })

  it.each([
    [
      'en',
      'resolved',
      'Your request PPL-1 was completed. <https://board.example.com/r/PPL-1|Open the request>',
    ],
    ['en', 'canceled', 'Your request PPL-1 was closed. <https://board.example.com/r/PPL-1|Open the request>'],
    [
      'pt-BR',
      'resolved',
      'Seu pedido PPL-1 foi concluído. <https://board.example.com/r/PPL-1|Abrir o pedido>',
    ],
    [
      'pt-BR',
      'unanswered',
      'Seu pedido PPL-1 foi encerrado. <https://board.example.com/r/PPL-1|Abrir o pedido>',
    ],
  ] as const)('tells about a closing without an answer in %s as %s', async (locale, resolution, text) => {
    vi.stubEnv('LOCALE', locale)
    await close(openRequest({ notifyRequester: true }), ATTENDANT, resolution)
    expect(dms).toEqual([{ personId: REQUESTER, text }])
  })

  it('sends one message for an answer and a closing together, in any order', async () => {
    const first = openRequest({ notifyRequester: true })
    await write(first, 'team', ATTENDANT)
    await close(first, ATTENDANT)
    expect(dms.map((dm) => dm.text)).toEqual([expect.stringContaining('There is an answer')])
    const second = createRequest({ boardId: 'people', title: 'Other', requesterId: REQUESTER }).id
    await close(second, ATTENDANT)
    await write(second, 'team', ATTENDANT)
    expect(dms.map((dm) => dm.text)).toEqual([
      expect.stringContaining('PPL-1'),
      expect.stringContaining('PPL-2 was completed'),
    ])
  })

  it('tells about a closing that comes some minutes after the answer', async () => {
    const id = openRequest({ notifyRequester: true })
    await write(id, 'team', ATTENDANT)
    vi.setSystemTime(new Date('2026-03-02T14:03:00Z'))
    await close(id, ATTENDANT)
    expect(dms).toHaveLength(2)
    expect(dms[1]?.text).toContain('was completed')
  })

  it('stays quiet about other stages, own closings and boards that keep it off', async () => {
    const id = openRequest({ notifyRequester: true })
    changeStage({ requestId: id, stage: 'doing', actorId: ATTENDANT })
    await settle()
    await close(id, REQUESTER)
    createBoard({ id: 'quiet', name: 'Quiet', prefix: 'QUI-', settings: settings() })
    await close(createRequest({ boardId: 'quiet', title: 'Quiet', requesterId: REQUESTER }).id, ATTENDANT)
    expect(dms).toEqual([])
  })

  it('survives the validation of the settings', () => {
    const parsed = boardSettingsSchema.parse(settings({ notifyRequester: true }))
    expect(parsed.rules.notifyRequester).toBe(true)
  })
})
