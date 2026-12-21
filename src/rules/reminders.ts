import { getBoardOrThrow } from '../domain/boards.js'
import { addDays, isDateValue, weekdayOf } from '../domain/dates.js'
import { emitRequestEvent } from '../domain/events.js'
import { insertActivity, listRequests } from '../domain/requests.js'
import type { Board, BoardReminder, Request } from '../domain/types.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { localParts } from './time.js'

const DEFAULT_REMINDER_HOUR = 9
const LATE_LIMIT_DAYS = 7
const SUNDAY = 0
const SATURDAY = 6

export function reminderDay(date: string, days: number): string {
  const day = addDays(date, days)
  const weekday = weekdayOf(day)
  if (weekday !== SATURDAY && weekday !== SUNDAY) return day
  if (days < 0) return addDays(day, weekday === SATURDAY ? -1 : -2)
  return addDays(day, weekday === SATURDAY ? 2 : 1)
}

export function reminderDue(input: {
  date: string
  days: number
  atHour: number
  today: string
  hour: number
}): boolean {
  const { date, days, atHour, today, hour } = input
  if (!isDateValue(date)) return false
  const day = reminderDay(date, days)
  if (today < day || (today === day && hour < atHour)) return false
  const last = days < 0 ? addDays(date, -1) : addDays(day, LATE_LIMIT_DAYS)
  return today <= last
}

function remind(request: Request, reminder: BoardReminder, date: string): void {
  const activity = insertActivity({
    requestId: request.id,
    kind: 'internal_note',
    at: new Date().toISOString(),
    origin: 'system',
    data: {
      text: messages().reminderRecord(reminder.name, date),
      reminder: { key: reminder.key, name: reminder.name, date, instructions: reminder.instructions },
    },
  })
  emitRequestEvent({ name: 'request.reminder_due', request, activity })
}

export function runReminders(board: Board, now: Date): void {
  const reminders = board.settings.rules.reminders ?? []
  if (reminders.length === 0 || !getBoardOrThrow(board.id).settings.agent?.enabled) return
  const local = localParts(now, board.settings.rules.timeZone ?? 'UTC')
  for (const request of listRequests({ boardId: board.id, open: true, limit: 10_000 })) {
    for (const reminder of reminders) {
      if (reminder.stages?.length && !reminder.stages.includes(request.stage)) continue
      const date = request.fields[reminder.field] ?? ''
      const due = reminderDue({
        date,
        days: reminder.days,
        atHour: reminder.atHour ?? DEFAULT_REMINDER_HOUR,
        today: local.dateKey,
        hour: local.hour,
      })
      if (!due) continue
      const mark = `reminder:${reminder.key}:${date}`
      if (latestMark(request.id, mark)) continue
      addMark(request.id, mark, now)
      remind(request, reminder, date)
    }
  }
}
