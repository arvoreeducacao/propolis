import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import {
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getRequestOrThrow,
  listActivities,
  recordHandoff,
} from '../domain/requests.js'
import type { BoardSettings } from '../domain/types.js'
import { type Notifier, setNotifier } from '../notify.js'
import { announceHandoff, notifyOwnerOfAssignment, reportAgentFailure } from './notices.js'
import { runRulesTick, startRules } from './scheduler.js'

const BASE = 'https://board.example.com/'

function settings(rules: Partial<BoardSettings['rules']> = {}): BoardSettings {
  return {
    ...defaultSettings(),
    agent: { enabled: true, name: 'Helper', endpoint: 'https://agents.example.com/hook' },
    rotation: [{ personId: 'slack:U0000000002' }],
    rules: { ...defaultSettings().rules, ...rules },
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('team notices', () => {
  const dms: { personId: string; text: string }[] = []
  const threadPosts: { requestId: string; text: string }[] = []
  const channelPosts: { channel: string; text: string; boardId?: string }[] = []
  const notifier: Notifier = {
    async sendDirectMessage(personId, text) {
      dms.push({ personId, text })
    },
    async postToRequestThread(requestId, text) {
      threadPosts.push({ requestId, text })
    },
    async postToChannel({ channel, text, boardId }) {
      channelPosts.push({ channel, text, boardId })
      return '1.1'
    },
    async threadLink(requestId) {
      return `https://slack.example.com/thread/${requestId}`
    },
  }

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    dms.length = 0
    channelPosts.length = 0
    threadPosts.length = 0
    setNotifier(notifier)
    upsertSlackPerson({ slackUserId: 'U0000000001', name: 'Rita Alves' })
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Caio Prado' })
    upsertSlackPerson({ slackUserId: 'U0000000003', name: 'Lia Moura' })
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-', settings: settings() })
  })

  it('tells the person the rotation picked on a board without an agent, with the request and both links', async () => {
    updateBoard('tech', { settings: { ...settings(), agent: undefined } })
    const stop = startRules({ baseUrl: BASE } as never)
    createRequest({
      boardId: 'tech',
      title: 'Report is empty',
      description:
        'The class report shows no students since Monday & nobody changed the class.\n\n<https://files.slack.com/files-pri/T1-F1/image.png|image.png>',
      requesterId: 'slack:U0000000001',
    })
    await settle()
    stop()
    expect(dms).toHaveLength(1)
    expect(dms[0]?.personId).toBe('slack:U0000000002')
    expect(dms[0]?.text).toContain('You have REQ-1: *Report is empty*')
    expect(dms[0]?.text).toContain('Requested by Rita Alves')
    expect(dms[0]?.text).toContain('since Monday &amp; nobody')
    expect(dms[0]?.text).toContain('<https://files.slack.com/files-pri/T1-F1/image.png|image.png>')
    expect(dms[0]?.text).not.toContain('&lt;https')
    expect(dms[0]?.text).toContain('<https://board.example.com/r/REQ-1|Open on the board>')
    expect(dms[0]?.text).toContain('<https://slack.example.com/thread/REQ-1|Open the thread>')
  })

  it('leaves a request without an owner while the agent works and picks one when the agent hands it off', async () => {
    const stop = startRules({ baseUrl: BASE } as never)
    const request = createRequest({
      boardId: 'tech',
      title: 'Report is empty',
      requesterId: 'slack:U0000000001',
    })
    await settle()
    expect(getRequestOrThrow(request.id).ownerId).toBeUndefined()
    expect(dms).toHaveLength(0)
    recordHandoff({
      requestId: request.id,
      title: 'Class report drops students moved mid-year',
      diagnosis: 'The report filters by the enrollment date.',
    })
    await settle()
    recordHandoff({ requestId: request.id, title: 'Again', diagnosis: 'Same cause.' })
    await settle()
    stop()
    expect(getRequestOrThrow(request.id).ownerId).toBe('slack:U0000000002')
    const owned = dms.filter((dm) => dm.personId === 'slack:U0000000002')
    expect(owned.map((dm) => dm.text.split('\n')[0])).toEqual([
      'REQ-1 was handed off to engineering and it is with you: *Class report drops students moved mid-year*',
      'REQ-1 was handed off to engineering and it is with you: *Again*',
    ])
    expect(dms.some((dm) => dm.text.startsWith('You have'))).toBe(false)
  })

  it('stays quiet when people take a request themselves, when it is closed or when the board turns it off', async () => {
    const assigned = (requestId: string, ownerId: string, actorId?: string) => {
      const request = assignOwner({ requestId, ownerId, actorId })
      const activity = listActivities(requestId).at(-1)
      return { name: 'request.assigned' as const, request, actorId, activity }
    }
    const first = createRequest({ boardId: 'tech', title: 'Help', requesterId: 'slack:U0000000001' })
    expect(
      await notifyOwnerOfAssignment(assigned(first.id, 'slack:U0000000003', 'slack:U0000000003'), BASE),
    ).toBe(false)
    expect(
      await notifyOwnerOfAssignment(assigned(first.id, 'slack:U0000000002', 'slack:U0000000003'), BASE),
    ).toBe(true)
    const closed = createRequest({ boardId: 'tech', title: 'Old', requesterId: 'slack:U0000000001' })
    changeStage({ requestId: closed.id, stage: 'done' })
    expect(await notifyOwnerOfAssignment(assigned(closed.id, 'slack:U0000000002'), BASE)).toBe(false)
    updateBoard('tech', { settings: settings({ notifyOwnerOnAssign: false }) })
    const quiet = createRequest({ boardId: 'tech', title: 'Quiet', requesterId: 'slack:U0000000001' })
    expect(await notifyOwnerOfAssignment(assigned(quiet.id, 'slack:U0000000002'), BASE)).toBe(false)
    expect(dms).toHaveLength(1)
  })

  it('announces a handoff only to the owner, never in a channel', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Report is empty',
      requesterId: 'slack:U0000000001',
      ownerId: 'slack:U0000000002',
    })
    const activity = recordHandoff({
      requestId: request.id,
      title: 'Class report drops students moved mid-year',
      diagnosis: 'The report filters by the enrollment date <before> the move.',
    })
    const sent = await announceHandoff(
      { name: 'request.handed_off', request: getRequestOrThrow(request.id), activity },
      BASE,
    )
    expect(sent).toBe(true)
    expect(channelPosts).toHaveLength(0)
    expect(dms).toHaveLength(1)
    expect(dms[0]?.text).toContain('&lt;before&gt;')
    expect(dms[0]?.personId).toBe('slack:U0000000002')
    expect(dms[0]?.text).toContain('it is with you')
  })

  describe('with one handoff message a day', () => {
    const day = (days: number, hour: number) => {
      const date = new Date()
      date.setUTCHours(hour, 5, 0, 0)
      date.setUTCDate(date.getUTCDate() + ((8 - date.getUTCDay()) % 7 || 7) + days)
      return date
    }
    const handedOff = (title: string, requesterId = 'slack:U0000000001') => {
      const request = createRequest({ boardId: 'tech', title, requesterId, ownerId: 'slack:U0000000002' })
      recordHandoff({ requestId: request.id, title: `${title}?`, diagnosis: 'Cause.' })
      return request
    }

    beforeEach(() => {
      updateBoard('tech', {
        settings: settings({
          handoffDigestAtHour: 17,
          nudgeAfterDays: undefined,
          workHours: { start: 8, end: 17 },
          timeZone: 'UTC',
        }),
      })
    })

    it('stays quiet at the handoff and sends one list at the chosen hour', async () => {
      const stop = startRules({ baseUrl: BASE } as never)
      const first = createRequest({
        boardId: 'tech',
        title: 'Report is empty',
        requesterId: 'slack:U0000000001',
      })
      recordHandoff({ requestId: first.id, title: 'Report is empty?', diagnosis: 'Cause.' })
      recordHandoff({ requestId: first.id, title: 'Report <again>', diagnosis: 'Cause.' })
      await settle()
      stop()
      expect(dms).toHaveLength(0)
      handedOff('Export fails')
      await runRulesTick(day(0, 16), BASE)
      expect(dms).toHaveLength(0)
      await runRulesTick(day(0, 17), BASE)
      await runRulesTick(day(0, 18), BASE)
      expect(dms).toHaveLength(1)
      expect(dms[0]?.personId).toBe('slack:U0000000002')
      const [header, ...rows] = (dms[0]?.text ?? '').split('\n')
      expect(header).toBe('2 requests are waiting for you:')
      expect(rows.sort()).toEqual([
        '• <https://board.example.com/r/REQ-1|REQ-1> Report &lt;again&gt;',
        '• <https://board.example.com/r/REQ-2|REQ-2> Export fails?',
      ])
      await runRulesTick(day(1, 17), BASE)
      expect(dms).toHaveLength(1)
    })

    it('leaves out what the owner answered, what waits on the requester and what closed', async () => {
      const answered = handedOff('Answered')
      changeStage({ requestId: answered.id, stage: 'doing', actorId: 'slack:U0000000002' })
      const waiting = handedOff('Waiting')
      changeStage({ requestId: waiting.id, stage: 'waiting_requester' })
      const closed = handedOff('Closed')
      changeStage({ requestId: closed.id, stage: 'done' })
      await runRulesTick(day(0, 17), BASE)
      expect(dms).toHaveLength(0)
    })

    it('waits for a working day and says how many did not fit', async () => {
      for (let index = 0; index < 17; index += 1) handedOff(`Help ${index}`)
      await runRulesTick(day(5, 17), BASE)
      expect(dms).toHaveLength(0)
      await runRulesTick(day(7, 17), BASE)
      const rows = (dms[0]?.text ?? '').split('\n')
      expect(rows[0]).toBe('17 requests are waiting for you:')
      expect(rows).toHaveLength(17)
      expect(rows.at(-1)).toBe('And 2 more on the board.')
    })

    it('tries again the next day when the message fails', async () => {
      handedOff('Report is empty')
      setNotifier({
        ...notifier,
        async sendDirectMessage() {
          throw new Error('slack is down')
        },
      })
      await runRulesTick(day(0, 17), BASE)
      setNotifier(notifier)
      await runRulesTick(day(0, 18), BASE)
      expect(dms).toHaveLength(0)
      await runRulesTick(day(1, 17), BASE)
      expect(dms).toHaveLength(1)
    })
  })

  it('reports an agent failure once an hour, only to the owner', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Report is empty',
      requesterId: 'slack:U0000000001',
      ownerId: 'slack:U0000000002',
    })
    const now = new Date('2026-03-02T14:00:00Z')
    expect(await reportAgentFailure(request.id, 'timeout', BASE, now)).toBe(true)
    expect(dms[0]?.text).toContain(':warning: Helper could not answer REQ-1')
    expect(dms[0]?.text).toContain('Reason: timeout')
    expect(await reportAgentFailure(request.id, 'timeout', BASE, new Date('2026-03-02T14:30:00Z'))).toBe(
      false,
    )
    expect(await reportAgentFailure(request.id, 'http 500', BASE, new Date('2026-03-02T15:10:00Z'))).toBe(
      true,
    )
    expect(dms[1]?.text).toContain('Someone needs to look at it.')
    expect(channelPosts).toHaveLength(0)
    changeStage({ requestId: request.id, stage: 'done' })
    expect(await reportAgentFailure(request.id, 'late', BASE, new Date('2026-03-02T17:00:00Z'))).toBe(false)
  })

  describe('when the agent reaches the daily spending limit', () => {
    const REASON = 'The agent could not answer (failed_limit_reached).'
    const today = new Date('2026-03-02T11:00:00Z')
    const tomorrow = new Date('2026-03-03T10:00:00Z')

    function openRequest(title: string) {
      return createRequest({
        boardId: 'tech',
        title,
        requesterId: 'slack:U0000000001',
        ownerId: 'slack:U0000000002',
      })
    }

    it('leaves one note a day on the request and sends no direct message', async () => {
      const request = openRequest('Report is empty')
      expect(await reportAgentFailure(request.id, REASON, BASE, today)).toBe(false)
      expect(await reportAgentFailure(request.id, 'agent_over_cap', BASE, today)).toBe(false)
      expect(dms).toHaveLength(0)
      const notes = listActivities(request.id).filter((activity) => activity.kind === 'internal_note')
      expect(notes).toHaveLength(1)
      expect(notes[0]?.data.text).toContain('Helper reached the AI spending limit of today')
    })

    it('tells the requester once a day in the thread that the answer comes later', async () => {
      const request = openRequest('Report is empty')
      await reportAgentFailure(request.id, REASON, BASE, today)
      await reportAgentFailure(request.id, REASON, BASE, today)
      expect(threadPosts).toHaveLength(1)
      expect(threadPosts[0]?.requestId).toBe(request.id)
      expect(threadPosts[0]?.text).toContain('next working day')
    })

    it('stays quiet in the thread while the team was the last to write, and tells the requester after they write', async () => {
      const request = openRequest('Report is empty')
      addMessage({ requestId: request.id, text: 'Looking at it', voice: 'team', origin: 'board' })
      await reportAgentFailure(request.id, REASON, BASE, today)
      expect(threadPosts).toHaveLength(0)
      addMessage({ requestId: request.id, text: 'Any news?', voice: 'requester', origin: 'slack' })
      await reportAgentFailure(request.id, REASON, BASE, today)
      expect(threadPosts).toHaveLength(1)
    })

    it('wakes the agent the next day, one request at a time and once each', async () => {
      const first = openRequest('Report is empty')
      const second = openRequest('Export fails')
      openRequest('Never stopped')
      await reportAgentFailure(first.id, REASON, BASE, today)
      await reportAgentFailure(second.id, REASON, BASE, today)
      const woken: string[] = []
      const stop = onRequestEvent((event) => {
        if (event.name === 'request.reminder_due') woken.push(event.request.id)
      })
      await runRulesTick(new Date('2026-03-02T12:00:00Z'), BASE)
      expect(woken).toEqual([])
      await runRulesTick(tomorrow, BASE)
      await settle()
      expect(woken).toHaveLength(1)
      await runRulesTick(new Date('2026-03-03T10:01:00Z'), BASE)
      await runRulesTick(new Date('2026-03-03T10:02:00Z'), BASE)
      await settle()
      stop()
      expect([...woken].sort()).toEqual([first.id, second.id].sort())
    })

    it('leaves a closed request alone', async () => {
      const request = openRequest('Report is empty')
      await reportAgentFailure(request.id, REASON, BASE, today)
      changeStage({ requestId: request.id, stage: 'done' })
      const woken: string[] = []
      const stop = onRequestEvent((event) => {
        if (event.name === 'request.reminder_due') woken.push(event.request.id)
      })
      await runRulesTick(tomorrow, BASE)
      await settle()
      stop()
      expect(woken).toEqual([])
    })
  })

  it('gives an unowned request to the rotation when the agent fails, and tells that person once', async () => {
    const request = createRequest({
      boardId: 'tech',
      title: 'Export fails',
      requesterId: 'slack:U0000000001',
    })
    expect(await reportAgentFailure(request.id, 'timeout', BASE, new Date('2026-03-02T14:00:00Z'))).toBe(true)
    expect(getRequestOrThrow(request.id).ownerId).toBe('slack:U0000000002')
    expect(listActivities(request.id).at(-1)?.data).toMatchObject({
      to: 'slack:U0000000002',
      reason: 'agent_failure',
    })
    expect(dms).toHaveLength(1)
    expect(dms[0]?.personId).toBe('slack:U0000000002')
    expect(dms[0]?.text).toContain(':warning: Helper could not answer REQ-1')
  })
})
