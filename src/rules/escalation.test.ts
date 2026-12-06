import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { changeStage, createRequest, getRequestOrThrow } from '../domain/requests.js'
import { type Notifier, type NudgeItem, setNotifier } from '../notify.js'
import { inWorkWindow, workWindowOf } from './decisions.js'
import { passFromNudge, resolveFromNudge } from './rotation.js'
import { runRulesTick } from './scheduler.js'

const SP = 'America/Sao_Paulo'

describe('it board rules', () => {
  const nudges: { personId: string; text: string; items: NudgeItem[] }[] = []
  const posts: string[] = []
  const notifierMock: Notifier = {
    async sendDirectMessage() {},
    async postToRequestThread(requestId) {
      posts.push(requestId)
    },
    async sendNudge(personId, text, items) {
      nudges.push({ personId, text, items })
    },
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T13:00:00Z'))
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    nudges.length = 0
    posts.length = 0
    setNotifier(notifierMock)
    createBoard({
      id: 'ti',
      name: 'TI',
      prefix: 'TI-',
      settings: {
        ...defaultSettings(),
        rotation: [{ personId: 'slack:A' }, { personId: 'slack:B' }, { personId: 'slack:C' }],
        rules: {
          nudgeAtHour: 9,
          nudgeAfterDays: 1,
          escalateAfterDays: 3,
          operators: ['slack:OP'],
          workHours: { start: 8, end: 19 },
          stillNeededAfterDays: 5,
          timeZone: SP,
        },
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses the configured work hours', () => {
    const window = workWindowOf({ nudgeAtHour: 9, workHours: { start: 8, end: 19 } })
    expect(window).toEqual({ start: 8, end: 19 })
    expect(workWindowOf({ nudgeAtHour: 9 })).toEqual({ start: 9, end: 13 })
    expect(inWorkWindow(new Date('2026-03-04T21:30:00Z'), SP, 8, 19)).toBe(true)
    expect(inWorkWindow(new Date('2026-03-04T22:30:00Z'), SP, 8, 19)).toBe(false)
    expect(inWorkWindow(new Date('2026-03-04T10:30:00Z'), SP, 8, 19)).toBe(false)
  })

  it('nudges the owner with buttons and escalates to operators after three days', async () => {
    const request = createRequest({
      boardId: 'ti',
      title: 'VPN',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'doing' })
    vi.setSystemTime(new Date('2026-03-03T14:00:00Z'))
    await runRulesTick(new Date())
    expect(nudges).toHaveLength(1)
    expect(nudges[0]?.personId).toBe('slack:A')
    expect(nudges[0]?.items).toEqual([expect.objectContaining({ requestId: 'TI-1', canPass: true })])
    vi.setSystemTime(new Date('2026-03-05T14:00:00Z'))
    await runRulesTick(new Date())
    await runRulesTick(new Date())
    expect(nudges.map((nudge) => nudge.personId)).toEqual(['slack:A', 'slack:A', 'slack:OP'])
  })

  it('does not nudge before the nudge hour even inside the work hours', async () => {
    const request = createRequest({
      boardId: 'ti',
      title: 'VPN',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'doing' })
    vi.setSystemTime(new Date('2026-03-03T11:30:00Z'))
    await runRulesTick(new Date())
    expect(nudges).toHaveLength(0)
  })

  it('resolves and passes from the nudge only for the owner or an operator', () => {
    const request = createRequest({
      boardId: 'ti',
      title: 'VPN',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    expect(passFromNudge(request.id, 'slack:B').result).toBe('not_allowed')
    expect(passFromNudge(request.id, 'slack:A')).toEqual({ result: 'passed', ownerId: 'slack:B' })
    expect(passFromNudge(request.id, 'slack:OP')).toEqual({ result: 'passed', ownerId: 'slack:C' })
    expect(passFromNudge(request.id, 'slack:C')).toEqual({ result: 'passed', ownerId: 'slack:A' })
    expect(resolveFromNudge(request.id, 'slack:B')).toBe('not_allowed')
    expect(resolveFromNudge(request.id, 'slack:A')).toBe('resolved')
    expect(getRequestOrThrow(request.id).stage).toBe('done')
    expect(resolveFromNudge(request.id, 'slack:A')).toBe('closed')
  })
})
