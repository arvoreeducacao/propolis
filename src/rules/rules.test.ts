import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertNamedPerson } from '../domain/people.js'
import {
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getRequestOrThrow,
  listActivities,
} from '../domain/requests.js'
import type { Request } from '../domain/types.js'
import { type Notifier, setNotifier } from '../notify.js'
import {
  autoCloseDecision,
  inWorkWindow,
  pickNextMember,
  shouldNotifyReply,
  stalledByOwner,
} from './decisions.js'
import { markAwaitingValidation } from './marks.js'
import {
  notifyOwnerOfReply,
  reopenOnReply,
  resetReplyDebounce,
  runRulesTick,
  startRules,
} from './scheduler.js'
import { businessDaysBetween, isBusinessDay, localParts } from './time.js'

const NY = 'America/New_York'
const BASE_URL = 'https://requests.example.com'

function at(iso: string): Date {
  return new Date(iso)
}

describe('time helpers', () => {
  it('reads local parts in a time zone', () => {
    const parts = localParts(at('2026-03-10T01:30:00Z'), NY)
    expect(parts.dateKey).toBe('2026-03-09')
    expect(parts.hour).toBe(21)
    expect(parts.weekday).toBe(1)
  })

  it('knows business days', () => {
    expect(isBusinessDay(at('2026-03-06T15:00:00Z'), 'UTC')).toBe(true)
    expect(isBusinessDay(at('2026-03-07T15:00:00Z'), 'UTC')).toBe(false)
    expect(isBusinessDay(at('2026-03-08T15:00:00Z'), 'UTC')).toBe(false)
  })

  it('counts business days across weekends', () => {
    expect(businessDaysBetween(at('2026-03-06T15:00:00Z'), at('2026-03-09T09:00:00Z'), 'UTC')).toBe(1)
    expect(businessDaysBetween(at('2026-03-06T15:00:00Z'), at('2026-03-06T23:00:00Z'), 'UTC')).toBe(0)
    expect(businessDaysBetween(at('2026-03-02T15:00:00Z'), at('2026-03-10T09:00:00Z'), 'UTC')).toBe(6)
    expect(businessDaysBetween(at('2026-03-10T09:00:00Z'), at('2026-03-02T15:00:00Z'), 'UTC')).toBe(0)
  })

  it('counts days by the local calendar, not by 24 hour blocks', () => {
    expect(businessDaysBetween(at('2026-03-10T03:00:00Z'), at('2026-03-10T13:00:00Z'), NY)).toBe(1)
  })
})

describe('decisions', () => {
  function waiting(lastVoiceAt: string, lastVoice: Request['lastVoice'] = 'team'): Request {
    return {
      id: 'REQ-1',
      boardId: 'tech',
      number: 1,
      title: 'T',
      summary: '',
      description: '',
      stage: 'waiting_requester',
      priority: 'medium',
      fields: {},
      requesterId: 'slack:U1',
      stageSince: lastVoiceAt,
      lastVoice,
      lastVoiceAt,
      createdAt: lastVoiceAt,
      updatedAt: lastVoiceAt,
    }
  }

  it('warns one business day before the limit and closes after it', () => {
    const request = waiting('2026-03-02T15:00:00Z')
    const base = { request, timeZone: 'UTC', afterBusinessDays: 3 }
    expect(autoCloseDecision({ ...base, now: at('2026-03-03T10:00:00Z') })).toBe('none')
    expect(autoCloseDecision({ ...base, now: at('2026-03-04T10:00:00Z') })).toBe('warn')
    expect(
      autoCloseDecision({ ...base, now: at('2026-03-05T10:00:00Z'), warnedAt: '2026-03-04T10:00:00.000Z' }),
    ).toBe('close')
    expect(
      autoCloseDecision({ ...base, now: at('2026-03-04T18:00:00Z'), warnedAt: '2026-03-04T10:00:00.000Z' }),
    ).toBe('none')
  })

  it('does not close without a prior warning, even when late', () => {
    const request = waiting('2026-03-02T15:00:00Z')
    expect(
      autoCloseDecision({ request, now: at('2026-03-12T10:00:00Z'), timeZone: 'UTC', afterBusinessDays: 3 }),
    ).toBe('warn')
  })

  it('ignores requests the requester spoke last on', () => {
    const request = waiting('2026-03-02T15:00:00Z', 'requester')
    expect(
      autoCloseDecision({ request, now: at('2026-03-20T10:00:00Z'), timeZone: 'UTC', afterBusinessDays: 3 }),
    ).toBe('none')
  })

  it('ignores an old warning from before the last team message', () => {
    const request = waiting('2026-03-09T15:00:00Z')
    const decision = autoCloseDecision({
      request,
      now: at('2026-03-10T10:00:00Z'),
      timeZone: 'UTC',
      afterBusinessDays: 3,
      warnedAt: '2026-03-04T10:00:00.000Z',
    })
    expect(decision).toBe('none')
  })

  it('opens the work window on business days only', () => {
    expect(inWorkWindow(at('2026-03-09T13:30:00Z'), NY, 9)).toBe(true)
    expect(inWorkWindow(at('2026-03-09T12:30:00Z'), NY, 9)).toBe(false)
    expect(inWorkWindow(at('2026-03-09T18:30:00Z'), NY, 9)).toBe(false)
    expect(inWorkWindow(at('2026-03-07T13:30:00Z'), NY, 9)).toBe(false)
  })

  it('debounces reply notices for ten minutes', () => {
    expect(shouldNotifyReply(undefined, 1000)).toBe(true)
    expect(shouldNotifyReply(0, 9 * 60_000)).toBe(false)
    expect(shouldNotifyReply(0, 10 * 60_000)).toBe(true)
  })

  it('rotates round-robin and skips members who are away', () => {
    const now = at('2026-03-09T10:00:00Z')
    const rotation = [
      { personId: 'a' },
      { personId: 'b', awayUntil: '2026-03-12T00:00:00Z' },
      { personId: 'c' },
    ]
    expect(pickNextMember(rotation, undefined, now)).toBe('a')
    expect(pickNextMember(rotation, 'a', now)).toBe('c')
    expect(pickNextMember(rotation, 'c', now)).toBe('a')
    expect(pickNextMember(rotation, 'b', at('2026-03-13T00:00:00Z'))).toBe('c')
    expect(
      pickNextMember([{ personId: 'x', awayUntil: '2026-04-01T00:00:00Z' }], undefined, now),
    ).toBeUndefined()
    expect(pickNextMember([], undefined, now)).toBeUndefined()
  })

  it('groups stalled requests by owner', () => {
    const base = waiting('2026-03-02T15:00:00Z')
    const stalled = { ...base, stage: 'doing' as const, ownerId: 'p1' }
    const fresh = { ...stalled, id: 'REQ-2', updatedAt: '2026-03-09T09:00:00Z' }
    const unowned = { ...stalled, id: 'REQ-3', ownerId: undefined }
    const waitingOne = { ...base, ownerId: 'p1', id: 'REQ-4' }
    const grouped = stalledByOwner([stalled, fresh, unowned, waitingOne], at('2026-03-09T10:00:00Z'), 2)
    expect([...grouped.keys()]).toEqual(['p1'])
    expect(grouped.get('p1')?.map((entry) => entry.request.id)).toEqual(['REQ-1'])
  })
})

describe('scheduler', () => {
  const dms: { personId: string; text: string }[] = []
  const posts: { requestId: string; text: string }[] = []
  const notifierMock: Notifier = {
    async sendDirectMessage(personId, text) {
      dms.push({ personId, text })
    },
    async postToRequestThread(requestId, text) {
      posts.push({ requestId, text })
    },
    async postToChannel() {
      return undefined
    },
    async threadLink() {
      return undefined
    },
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at('2026-03-02T14:00:00Z'))
    openTestDatabase()
    clearRequestEventListeners()
    resetReplyDebounce()
    dms.length = 0
    posts.length = 0
    setNotifier(notifierMock)
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: {
        ...defaultSettings(),
        rotation: [{ personId: 'slack:A' }, { personId: 'slack:B' }],
        rules: {
          nudgeAtHour: 9,
          nudgeAfterDays: 2,
          notifyOwnerOnReply: true,
          autoCloseAfterBusinessDays: 3,
          stillNeededAfterDays: 14,
          timeZone: NY,
        },
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends one morning nudge per owner per day', async () => {
    const first = createRequest({
      boardId: 'tech',
      title: 'Stuck export',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: first.id, stage: 'doing' })
    vi.setSystemTime(at('2026-03-05T14:00:00Z'))
    await runRulesTick(new Date())
    await runRulesTick(new Date())
    expect(dms).toHaveLength(1)
    expect(dms[0]?.personId).toBe('slack:A')
    expect(dms[0]?.text).toContain('REQ-1')
    vi.setSystemTime(at('2026-03-06T14:00:00Z'))
    await runRulesTick(new Date())
    expect(dms).toHaveLength(2)
  })

  it('does not nudge outside the window or on weekends', async () => {
    createRequest({ boardId: 'tech', title: 'Stuck export', requesterId: 'slack:U1', ownerId: 'slack:A' })
    vi.setSystemTime(at('2026-03-05T03:00:00Z'))
    await runRulesTick(new Date())
    vi.setSystemTime(at('2026-03-07T14:00:00Z'))
    await runRulesTick(new Date())
    expect(dms).toHaveLength(0)
  })

  it('warns, then closes as unanswered after the requester stays silent', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Need details',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'waiting_requester' })
    addMessage({ requestId: request.id, text: 'Can you share a screenshot?', voice: 'team', origin: 'board' })
    vi.setSystemTime(at('2026-03-03T14:00:00Z'))
    await runRulesTick(new Date())
    expect(posts).toHaveLength(0)
    vi.setSystemTime(at('2026-03-04T14:00:00Z'))
    await runRulesTick(new Date())
    await runRulesTick(new Date())
    expect(posts).toHaveLength(1)
    expect(getRequestOrThrow(request.id).stage).toBe('waiting_requester')
    vi.setSystemTime(at('2026-03-05T14:00:00Z'))
    await runRulesTick(new Date())
    const closed = getRequestOrThrow(request.id)
    expect(closed.stage).toBe('done')
    expect(closed.resolution).toBe('unanswered')
    expect(posts).toHaveLength(2)
    expect(listActivities(request.id).some((activity) => activity.kind === 'internal_note')).toBe(true)
  })

  it.each([
    [undefined, 0],
    [true, 1],
  ])(
    'on a silent board, posts only the auto-close note, and only when asked (%s)',
    async (note, expected) => {
      createBoard({
        id: 'silent',
        name: 'Silent',
        prefix: 'SIL-',
        settings: {
          ...defaultSettings(),
          rules: {
            autoCloseAfterBusinessDays: 3,
            reopenOnReply: true,
            slackNotices: false,
            autoCloseNoteInThread: note,
            timeZone: NY,
          },
        },
      })
      const request = createRequest({ boardId: 'silent', title: 'Report', requesterId: 'slack:U1' })
      changeStage({ requestId: request.id, stage: 'waiting_requester' })
      addMessage({ requestId: request.id, text: 'Which school?', voice: 'agent', origin: 'agent' })
      vi.setSystemTime(at('2026-03-04T14:00:00Z'))
      await runRulesTick(new Date())
      expect(posts).toHaveLength(0)
      vi.setSystemTime(at('2026-03-05T14:00:00Z'))
      await runRulesTick(new Date())
      expect(getRequestOrThrow(request.id).resolution).toBe('unanswered')
      expect(posts).toHaveLength(expected)
      if (note) expect(posts[0]?.text).toContain('reply here')
    },
  )

  it('closes as resolved when the fix was sent for validation and nobody reports a problem', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Export drops accents',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'waiting_requester' })
    markAwaitingValidation(request.id, new Date())
    addMessage({ requestId: request.id, text: 'The fix is live.', voice: 'agent', origin: 'agent' })
    vi.setSystemTime(at('2026-03-04T14:00:00Z'))
    await runRulesTick(new Date())
    expect(posts[0]?.text).toContain('closed as resolved')
    vi.setSystemTime(at('2026-03-05T14:00:00Z'))
    await runRulesTick(new Date())
    const closed = getRequestOrThrow(request.id)
    expect(closed.stage).toBe('done')
    expect(closed.resolution).toBe('resolved')
    expect(posts[1]?.text).toContain('Closed as resolved')
  })

  it('opens a request closed without an answer again when its requester replies', async () => {
    createBoard({
      id: 'assets',
      name: 'Assets',
      prefix: 'AST-',
      settings: {
        ...defaultSettings(),
        rotation: [{ personId: 'slack:A' }],
        rules: { autoCloseAfterBusinessDays: 3, reopenOnReply: true, timeZone: NY },
      },
    })
    const reply = (requestId: string, voice: 'requester' | 'team') => {
      const activity = addMessage({
        requestId,
        text: 'Still need it',
        voice,
        actorId: 'slack:U1',
        origin: 'slack',
      })
      return { name: 'request.commented' as const, request: getRequestOrThrow(requestId), activity }
    }
    const quiet = createRequest({
      boardId: 'assets',
      title: 'Video',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: quiet.id, stage: 'waiting_requester' })
    addMessage({ requestId: quiet.id, text: 'Here is the preview', voice: 'team', origin: 'board' })
    for (const day of ['2026-03-04T14:00:00Z', '2026-03-05T14:00:00Z']) {
      vi.setSystemTime(at(day))
      await runRulesTick(new Date())
    }
    expect(getRequestOrThrow(quiet.id).resolution).toBe('unanswered')
    expect(posts.at(-1)?.text).toContain('reply here')
    expect(reopenOnReply(reply(quiet.id, 'team'))).toBe(false)
    expect(reopenOnReply(reply(quiet.id, 'requester'))).toBe(true)
    const reopened = getRequestOrThrow(quiet.id)
    expect(reopened.stage).toBe('doing')
    expect(reopened.resolution).toBeUndefined()
    expect(reopened.closedAt).toBeUndefined()

    const resolved = createRequest({
      boardId: 'assets',
      title: 'Done',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: resolved.id, stage: 'done', resolution: 'resolved' })
    expect(reopenOnReply(reply(resolved.id, 'requester'))).toBe(false)

    const elsewhere = createRequest({
      boardId: 'tech',
      title: 'Other',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: elsewhere.id, stage: 'done', resolution: 'unanswered' })
    expect(reopenOnReply(reply(elsewhere.id, 'requester'))).toBe(false)
    expect(getRequestOrThrow(elsewhere.id).stage).toBe('done')
  })

  it('closes as unanswered when the request went back to waiting after the validation', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Export drops accents',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'waiting_requester' })
    markAwaitingValidation(request.id, new Date())
    vi.setSystemTime(at('2026-03-02T15:00:00Z'))
    changeStage({ requestId: request.id, stage: 'doing' })
    changeStage({ requestId: request.id, stage: 'waiting_requester' })
    addMessage({ requestId: request.id, text: 'Which file?', voice: 'team', origin: 'board' })
    vi.setSystemTime(at('2026-03-04T14:00:00Z'))
    await runRulesTick(new Date())
    vi.setSystemTime(at('2026-03-05T14:00:00Z'))
    await runRulesTick(new Date())
    expect(getRequestOrThrow(request.id).resolution).toBe('unanswered')
  })

  it('does not close when the requester answers in time', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Need details',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    changeStage({ requestId: request.id, stage: 'waiting_requester' })
    addMessage({ requestId: request.id, text: 'Details?', voice: 'team', origin: 'board' })
    vi.setSystemTime(at('2026-03-04T14:00:00Z'))
    await runRulesTick(new Date())
    addMessage({ requestId: request.id, text: 'Here they are', voice: 'requester', origin: 'slack' })
    vi.setSystemTime(at('2026-03-06T14:00:00Z'))
    await runRulesTick(new Date())
    expect(getRequestOrThrow(request.id).stage).toBe('waiting_requester')
  })

  it('asks once whether an old unowned request is still needed', async () => {
    clearRequestEventListeners()
    const request = createRequest({ boardId: 'tech', title: 'Old idea', requesterId: 'slack:U1' })
    vi.setSystemTime(at('2026-03-17T14:00:00Z'))
    await runRulesTick(new Date())
    await runRulesTick(new Date())
    vi.setSystemTime(at('2026-03-18T14:00:00Z'))
    await runRulesTick(new Date())
    expect(posts.filter((post) => post.requestId === request.id)).toHaveLength(1)
  })

  it('assigns new requests round-robin through the rotation listener', async () => {
    const stop = startRules({} as never)
    const first = createRequest({ boardId: 'tech', title: 'One', requesterId: 'slack:U1' })
    const second = createRequest({ boardId: 'tech', title: 'Two', requesterId: 'slack:U1' })
    const third = createRequest({ boardId: 'tech', title: 'Three', requesterId: 'slack:U1' })
    const owned = createRequest({
      boardId: 'tech',
      title: 'Four',
      requesterId: 'slack:U1',
      ownerId: 'slack:B',
    })
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    stop()
    expect(getRequestOrThrow(first.id).ownerId).toBe('slack:A')
    expect(getRequestOrThrow(second.id).ownerId).toBe('slack:B')
    expect(getRequestOrThrow(third.id).ownerId).toBe('slack:A')
    expect(getRequestOrThrow(owned.id).ownerId).toBe('slack:B')
  })

  it('notifies the owner when the requester replies, debounced', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Help',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    const event = (text: string) => {
      const activity = addMessage({ requestId: request.id, text, voice: 'requester', origin: 'slack' })
      return { name: 'request.commented' as const, request: getRequestOrThrow(request.id), activity }
    }
    expect(await notifyOwnerOfReply(event('first'), BASE_URL, 1_000)).toBe(true)
    expect(await notifyOwnerOfReply(event('second'), BASE_URL, 60_000)).toBe(false)
    expect(await notifyOwnerOfReply(event('third'), BASE_URL, 11 * 60_000)).toBe(true)
    expect(dms).toHaveLength(2)
    expect(dms[0]?.text).toContain('first')
    assignOwner({ requestId: request.id, ownerId: undefined })
    expect(await notifyOwnerOfReply(event('fourth'), BASE_URL, 99 * 60_000)).toBe(false)
  })

  it('ignores team replies', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Help',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    const activity = addMessage({ requestId: request.id, text: 'On it', voice: 'team', origin: 'board' })
    const sent = await notifyOwnerOfReply(
      { name: 'request.commented', request: getRequestOrThrow(request.id), activity },
      BASE_URL,
    )
    expect(sent).toBe(false)
  })

  it('keeps the title and the text of a reply out of Slack on a restricted board', async () => {
    createBoard({
      id: 'people',
      name: 'People',
      prefix: 'PPL-',
      settings: {
        ...defaultSettings(),
        access: { members: ['slack:A'] },
        rules: { notifyOwnerOnReply: true },
      },
    })
    upsertNamedPerson({ id: 'slack:U1', name: 'Robin <Doe>' })
    const request = createRequest({
      boardId: 'people',
      title: 'Private subject',
      requesterId: 'slack:U1',
      ownerId: 'slack:A',
    })
    const activity = addMessage({
      requestId: request.id,
      text: 'sam@example.com is 9 years old',
      voice: 'requester',
      origin: 'board',
      actorId: 'slack:U1',
    })
    const event = { name: 'request.commented' as const, request: getRequestOrThrow(request.id), activity }
    expect(await notifyOwnerOfReply(event, `${BASE_URL}/`)).toBe(true)
    expect(dms).toEqual([
      {
        personId: 'slack:A',
        text: `Robin &lt;Doe&gt; replied on PPL-1. <${BASE_URL}/r/PPL-1|Open the request>`,
      },
    ])
  })
})
