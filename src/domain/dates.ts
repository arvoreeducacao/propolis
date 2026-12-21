const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86_400_000

export const DATE_FORMAT_HINT = 'YYYY-MM-DD'

export function isDateValue(value: string): boolean {
  const match = DATE_VALUE.exec(value)
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function addDays(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export function weekdayOf(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay()
}
