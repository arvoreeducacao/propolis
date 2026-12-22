import type { Locale } from './i18n.js'

export const STAGES = ['new', 'investigating', 'doing', 'waiting_requester', 'done'] as const

export type StageName = (typeof STAGES)[number]

export function initials(name: string | undefined): string {
  if (!name) return '?'
  const parts = name
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0] ?? ''
  const last = parts.length > 1 ? (parts[parts.length - 1] ?? '') : ''
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
}

export function agoParts(iso: string, now = Date.now()): { value: number; unit: 'min' | 'h' | 'd' } {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
  if (minutes < 60) return { value: Math.max(1, minutes), unit: 'min' }
  const hours = Math.round(minutes / 60)
  if (hours < 48) return { value: hours, unit: 'h' }
  return { value: Math.round(hours / 24), unit: 'd' }
}

export function ago(iso: string): string {
  const { value, unit } = agoParts(iso)
  return `${value} ${unit}`
}

export function clock(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

export function dayLabel(
  iso: string,
  locale: Locale,
  words: { today: string; yesterday: string },
  now = new Date(),
): string {
  const date = new Date(iso)
  const daysBack = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)
  if (date >= daysBack(0)) return words.today
  if (date >= daysBack(1)) return words.yesterday
  const label = date.toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
  return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1)
}

export function dateTime(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleString(locale, {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function slug(label: string): string {
  const base = label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return /^[a-z]/.test(base) ? base : `f_${base}`
}

export function uniqueKey(label: string, taken: string[]): string {
  const base = slug(label || 'item')
  let candidate = base
  let counter = 2
  while (taken.includes(candidate)) {
    candidate = `${base}_${counter}`
    counter += 1
  }
  return candidate
}

export function startOfDayDaysAgo(days: number): string {
  const date = new Date()
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString()
}

export function slackLink(channel: string, threadTs: string): string {
  return `https://slack.com/app_redirect?channel=${encodeURIComponent(channel)}&message_ts=${encodeURIComponent(threadTs)}`
}

export function optionValue(label: string, taken: string[]): string {
  const base =
    label
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'option'
  let candidate = base
  let counter = 2
  while (taken.includes(candidate)) {
    candidate = `${base}-${counter}`
    counter += 1
  }
  return candidate
}

export function isHttpUrl(value?: string): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}
