import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildBriefing } from '../agents/briefing.js'
import { shouldDispatch } from '../agents/dispatcher.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { isDateValue } from '../domain/dates.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { changeStage, createRequest, listActivities, updateDetails } from '../domain/requests.js'
import type { BoardSettings, RequestEvent } from '../domain/types.js'
import { boardSettingsSchema } from '../server/schemas.js'
import { reminderDay, reminderDue } from './reminders.js'
import { runRulesTick } from './scheduler.js'

const SP = 'America/Sao_Paulo'

function settings(agentOn = true): BoardSettings {
  return {
    ...defaultSettings(),
    fields: [{ key: 'visit_date', label: 'Visit date', kind: 'date' }],
    agent: { enabled: agentOn, name: 'Helper', endpoint: 'https://agent.example.com/messages' },
    rules: {
      timeZone: SP,
      workHours: { start: 8, end: 19 },
      reminders: [
        {
          key: 'confirm',
          name: 'Confirm the visit',
          field: 'visit_date',
          days: -3,
          instructions: 'Ask the requester to confirm.',
        },
        {
          key: 'note',
          name: 'Visit note',
          field: 'visit_date',
          days: 1,
          stages: ['doing'],
          instructions: 'Remind the owner of the note.',
        },
      ],
    },
  }
}

describe('date values', () => {
  it('accepts only real days', () => {
    expect(isDateValue('2028-02-29')).toBe(true)
    expect(isDateValue('2027-02-29')).toBe(false)
    expect(isDateValue('20/01/2027')).toBe(false)
    expect(isDateValue('2027-01-20T10:00')).toBe(false)
  })
})

describe('reminder day', () => {
  it('moves a weekend back before the date and forward after it', () => {
    expect(reminderDay('2027-01-20', -3)).toBe('2027-01-15')
    expect(reminderDay('2027-01-18', -1)).toBe('2027-01-15')
    expect(reminderDay('2027-01-22', 1)).toBe('2027-01-25')
    expect(reminderDay('2027-01-23', 1)).toBe('2027-01-25')
    expect(reminderDay('2027-01-20', 1)).toBe('2027-01-21')
  })

  it('runs late until the date, or for a week after it', () => {
    const before = { date: '2027-01-21', days: -3, atHour: 9 }
    expect(reminderDue({ ...before, today: '2027-01-18', hour: 8 })).toBe(false)
    expect(reminderDue({ ...before, today: '2027-01-18', hour: 9 })).toBe(true)
    expect(reminderDue({ ...before, today: '2027-01-20', hour: 8 })).toBe(true)
    expect(reminderDue({ ...before, today: '2027-01-21', hour: 9 })).toBe(false)
    const after = { date: '2027-01-20', days: 1, atHour: 9 }
    expect(reminderDue({ ...after, today: '2027-01-20', hour: 12 })).toBe(false)
    expect(reminderDue({ ...after, today: '2027-01-28', hour: 9 })).toBe(true)
    expect(reminderDue({ ...after, today: '2027-01-29', hour: 9 })).toBe(false)
    expect(reminderDue({ ...after, date: 'soon', today: '2027-01-21', hour: 9 })).toBe(false)
  })
})

describe('reminders of a board', () => {
  let due: RequestEvent[] = []

  const board = (agentOn = true) =>
    createBoard({ id: 'visits', name: 'Visits', prefix: 'VIS-', settings: settings(agentOn) })

  const open = (date: string) =>
    createRequest({
      boardId: 'visits',
      title: 'Visit',
      requesterId: 'slack:U1',
      fields: { visit_date: date },
    })

  const tick = async (iso: string) => {
    vi.setSystemTime(new Date(iso))
    await runRulesTick(new Date())
    await new Promise((resolve) => setImmediate(resolve))
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-11T13:00:00Z'))
    openTestDatabase()
    clearRequestEventListeners()
    due = []
    onRequestEvent((event) => {
      if (event.name === 'request.reminder_due') due.push(event)
    })
  })

  afterEach(() => {
    clearRequestEventListeners()
    vi.useRealTimers()
  })

  it('wakes the agent once per date and again when the date changes', async () => {
    board()
    const request = open('2027-01-21')
    await tick('2027-01-15T15:00:00Z')
    expect(due).toHaveLength(0)
    await tick('2027-01-18T12:30:00Z')
    await tick('2027-01-18T12:31:00Z')
    expect(due).toHaveLength(1)
    const event = due[0] as RequestEvent
    expect(shouldDispatch(event)).toBe(true)
    expect(buildBriefing(event)).toContain('What to do: Ask the requester to confirm.')
    expect(listActivities(request.id).filter((activity) => activity.data.reminder)).toHaveLength(1)
    updateDetails({ requestId: request.id, fields: { visit_date: '2027-01-29' } })
    await tick('2027-01-26T12:30:00Z')
    expect(
      due.map((entry) => (entry.activity?.data.reminder as { date?: string } | undefined)?.date),
    ).toEqual(['2027-01-21', '2027-01-29'])
  })

  it('respects the stages of the reminder and skips closed requests', async () => {
    board()
    const waiting = open('2027-01-12')
    const doing = open('2027-01-12')
    const closed = open('2027-01-12')
    changeStage({ requestId: waiting.id, stage: 'waiting_requester' })
    changeStage({ requestId: doing.id, stage: 'doing' })
    changeStage({ requestId: closed.id, stage: 'done', resolution: 'canceled' })
    await tick('2027-01-13T13:00:00Z')
    expect(due.map((event) => event.request.id)).toEqual([doing.id])
  })

  it('stays quiet on a board without an agent', async () => {
    board(false)
    open('2027-01-21')
    await tick('2027-01-18T13:00:00Z')
    expect(due).toHaveLength(0)
  })
})

describe('reminder settings', () => {
  it('needs a date field and unique keys', () => {
    const valid = settings()
    expect(boardSettingsSchema.safeParse(valid).success).toBe(true)
    const [first] = valid.rules.reminders ?? []
    const broken = {
      ...valid,
      rules: { ...valid.rules, reminders: [first, { ...first, field: 'other' }] },
    }
    const result = boardSettingsSchema.safeParse(broken)
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      'duplicate reminder key',
      'must be a date field',
    ])
  })
})
