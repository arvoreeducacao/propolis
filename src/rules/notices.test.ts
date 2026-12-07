import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import {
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
import { startRules } from './scheduler.js'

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
  const channelPosts: { channel: string; text: string; boardId?: string }[] = []
  const notifier: Notifier = {
    async sendDirectMessage(personId, text) {
      dms.push({ personId, text })
    },
    async postToRequestThread() {},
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

  it('announces a handoff in the team channel and to the owner', async () => {
    updateBoard('tech', { settings: settings({ teamSlackChannelId: 'C0000000009' }) })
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
    expect(channelPosts[0]?.channel).toBe('C0000000009')
    expect(channelPosts[0]?.boardId).toBe(request.boardId)
    expect(channelPosts[0]?.text).toContain(':hammer_and_wrench: REQ-1 was handed off to engineering')
    expect(channelPosts[0]?.text).toContain(
      'Diagnosis: The report filters by the enrollment date &lt;before&gt;',
    )
    expect(channelPosts[0]?.text).toContain('Owner: <@U0000000002>')
    expect(dms[0]?.personId).toBe('slack:U0000000002')
    expect(dms[0]?.text).toContain('it is with you')
  })

  it('reports an agent failure once an hour, in the team channel or to the owner', async () => {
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
    updateBoard('tech', { settings: settings({ teamSlackChannelId: 'C0000000009' }) })
    expect(await reportAgentFailure(request.id, 'http 500', BASE, new Date('2026-03-02T15:10:00Z'))).toBe(
      true,
    )
    expect(channelPosts[0]?.text).toContain('Owner: <@U0000000002>. Someone needs to look at it.')
    changeStage({ requestId: request.id, stage: 'done' })
    expect(await reportAgentFailure(request.id, 'late', BASE, new Date('2026-03-02T17:00:00Z'))).toBe(false)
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
