import type { Locale } from './i18n.js'

const DAY = 86_400_000
export const NO_WEEK = 'none'

function parse(value: string): Date {
  return new Date(`${value}T00:00:00Z`)
}

function format(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function today(): string {
  const now = new Date()
  return format(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())))
}

export function mondayOf(value: string): string {
  const date = parse(value)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return format(date)
}

export function addWeeks(value: string, weeks: number): string {
  return format(new Date(parse(value).getTime() + weeks * 7 * DAY))
}

export function weeksBetween(from: string, to: string): string[] {
  const weeks: string[] = []
  let cursor = mondayOf(from)
  const last = mondayOf(to)
  while (cursor <= last && weeks.length < 260) {
    weeks.push(cursor)
    cursor = addWeeks(cursor, 1)
  }
  return weeks
}

export function shortDate(value: string, locale: Locale): string {
  return parse(value)
    .toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
    .replace('.', '')
}

export function longDate(value: string, locale: Locale): string {
  return parse(value).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function defaultWindowStart(startsOn: string, endsOn: string, size: number): string {
  const current = mondayOf(today())
  const first = mondayOf(startsOn)
  const last = mondayOf(endsOn)
  if (current < first) return first
  if (current > last) {
    return latest(first, addWeeks(last, -(size - 1)))
  }
  return latest(first, addWeeks(current, -1))
}

function latest(a: string, b: string): string {
  return [a, b].sort()[1] as string
}
