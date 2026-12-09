import type { Request, RotationMember } from '../domain/types.js'
import { businessDaysBetween, elapsedDays, localParts } from './time.js'

export const WORK_WINDOW_HOURS = 4
export const REPLY_DEBOUNCE_MS = 10 * 60_000

export function inWorkWindow(now: Date, timeZone: string, startHour: number, endHour?: number): boolean {
  const parts = localParts(now, timeZone)
  if (parts.weekday === 0 || parts.weekday === 6) return false
  return parts.hour >= startHour && parts.hour < (endHour ?? startHour + WORK_WINDOW_HOURS)
}

export function workWindowOf(rules: { nudgeAtHour?: number; workHours?: { start: number; end: number } }): {
  start: number
  end: number
} {
  if (rules.workHours) return rules.workHours
  const start = rules.nudgeAtHour ?? 9
  return { start, end: start + WORK_WINDOW_HOURS }
}

export function nudgeHourReached(now: Date, timeZone: string, nudgeAtHour: number, endHour: number): boolean {
  return inWorkWindow(now, timeZone, nudgeAtHour, Math.max(endHour, nudgeAtHour + 1))
}

export function stalledByOwner(
  requests: Request[],
  now: Date,
  afterDays: number,
): Map<string, { request: Request; idleDays: number }[]> {
  const result = new Map<string, { request: Request; idleDays: number }[]>()
  for (const request of requests) {
    if (request.stage === 'done' || request.stage === 'waiting_requester' || !request.ownerId) continue
    const idle = elapsedDays(new Date(request.updatedAt), now)
    if (idle < afterDays) continue
    const list = result.get(request.ownerId) ?? []
    list.push({ request, idleDays: Math.floor(idle) })
    result.set(request.ownerId, list)
  }
  return result
}

export type AutoCloseDecision = 'none' | 'warn' | 'close'

export function autoCloseDecision(input: {
  request: Request
  now: Date
  timeZone: string
  afterBusinessDays: number
  warnedAt?: string
}): AutoCloseDecision {
  const { request, now, timeZone } = input
  if (request.stage !== 'waiting_requester') return 'none'
  if (request.lastVoice !== 'team' && request.lastVoice !== 'agent') return 'none'
  const since = new Date(request.lastVoiceAt ?? request.stageSince)
  const quiet = businessDaysBetween(since, now, timeZone)
  const warnedAt =
    input.warnedAt && input.warnedAt > since.toISOString() ? new Date(input.warnedAt) : undefined
  if (warnedAt) {
    const sinceWarning = businessDaysBetween(warnedAt, now, timeZone)
    return quiet >= input.afterBusinessDays && sinceWarning >= 1 ? 'close' : 'none'
  }
  return quiet >= input.afterBusinessDays - 1 ? 'warn' : 'none'
}

const DAY_MS = 86_400_000
const AUTO_CLOSE_HORIZON_DAYS = 31

export function autoCloseDay(input: {
  request: Request
  now: Date
  timeZone: string
  afterBusinessDays: number
  window: { start: number; end: number }
  warnedAt?: string
}): string | undefined {
  let warnedAt = input.warnedAt
  for (let offset = 0; offset <= AUTO_CLOSE_HORIZON_DAYS; offset += 1) {
    const day = new Date(input.now.getTime() + offset * DAY_MS)
    const parts = localParts(day, input.timeZone)
    if (parts.weekday === 0 || parts.weekday === 6) continue
    if (offset === 0 && parts.hour >= input.window.end) continue
    const decision = autoCloseDecision({ ...input, now: day, warnedAt })
    if (decision === 'close') return parts.dateKey
    if (decision === 'warn') warnedAt = day.toISOString()
  }
  return undefined
}

export function needsStillNeededQuestion(input: {
  request: Request
  now: Date
  afterDays: number
  alreadyAsked: boolean
}): boolean {
  const { request } = input
  if (input.alreadyAsked || request.stage === 'done' || request.ownerId) return false
  return elapsedDays(new Date(request.createdAt), input.now) >= input.afterDays
}

export function shouldNotifyReply(lastNotifiedAt: number | undefined, nowMs: number): boolean {
  return lastNotifiedAt === undefined || nowMs - lastNotifiedAt >= REPLY_DEBOUNCE_MS
}

export function stalledForOperators(
  grouped: Map<string, { request: Request; idleDays: number }[]>,
  afterDays: number,
): { request: Request; idleDays: number }[] {
  return [...grouped.values()].flat().filter((entry) => entry.idleDays >= afterDays)
}

export function pickNextMember(
  rotation: RotationMember[],
  lastPersonId: string | undefined,
  now: Date,
): string | undefined {
  if (rotation.length === 0) return undefined
  const lastIndex = rotation.findIndex((member) => member.personId === lastPersonId)
  for (let step = 1; step <= rotation.length; step += 1) {
    const member = rotation[(lastIndex + step + rotation.length) % rotation.length] as RotationMember
    const away = member.awayUntil && new Date(member.awayUntil).getTime() > now.getTime()
    if (!away) return member.personId
  }
  return undefined
}
