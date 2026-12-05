import type { Request, Voice } from '../domain/types.js'

export const MAX_TITLE_LENGTH = 80

export interface SlackFile {
  name?: string
  url_private?: string
  mimetype?: string
}

export interface SlackMessageEvent {
  type?: string
  subtype?: string
  user?: string
  bot_id?: string
  text?: string
  ts: string
  thread_ts?: string
  channel: string
  channel_type?: string
  files?: SlackFile[]
}

export interface MentionCandidate {
  name: string
  slackUserId?: string
}

export function titleFromText(text: string, fallback: string, max = MAX_TITLE_LENGTH): string {
  const first = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!first) return fallback
  const chars = Array.from(first)
  if (chars.length <= max) return first
  const cut = chars.slice(0, max - 1).join('')
  const lastSpace = cut.lastIndexOf(' ')
  const base = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut
  return `${base.trimEnd()}…`
}

export function escapeSlackText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function convertMentions(text: string, people: MentionCandidate[]): string {
  const known = people.filter((person) => person.slackUserId && person.name.trim().length > 0)
  const firstNames = new Map<string, number>()
  for (const person of known) {
    const first = person.name.trim().split(/\s+/)[0]?.toLowerCase()
    if (first) firstNames.set(first, (firstNames.get(first) ?? 0) + 1)
  }
  const aliases: { alias: string; slackUserId: string }[] = []
  for (const person of known) {
    const full = person.name.trim()
    aliases.push({ alias: full, slackUserId: person.slackUserId as string })
    const first = full.split(/\s+/)[0] as string
    if (first.toLowerCase() !== full.toLowerCase() && firstNames.get(first.toLowerCase()) === 1) {
      aliases.push({ alias: first, slackUserId: person.slackUserId as string })
    }
  }
  aliases.sort((a, b) => b.alias.length - a.alias.length)
  let output = text
  for (const { alias, slackUserId } of aliases) {
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRegExp(alias)}(?![\\p{L}\\p{N}_])`, 'giu')
    output = output.replace(pattern, (_match, prefix: string) => `${prefix}<@${slackUserId}>`)
  }
  return output
}

export function extractMentionIds(text: string): string[] {
  const ids = new Set<string>()
  for (const match of text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)) ids.add(match[1] as string)
  return [...ids]
}

export function slackToPlain(text: string, names: ReadonlyMap<string, string>): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_match, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, (_match, name: string) => `#${name}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (_match, word: string) => `@${word}`)
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, (_match, url: string, label: string) => `${label} (${url})`)
    .replace(/<(https?:\/\/[^>]+)>/g, (_match, url: string) => url)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

export function voiceFor(authorId: string, request: Pick<Request, 'requesterId'>): Voice {
  return authorId === request.requesterId ? 'requester' : 'team'
}

export type IgnoreReason = 'bot' | 'self' | 'no_user' | 'subtype' | 'empty'

export function ignoreReason(
  event: SlackMessageEvent,
  botUserId: string | undefined,
): IgnoreReason | undefined {
  if (event.bot_id) return 'bot'
  if (!event.user) return 'no_user'
  if (botUserId && event.user === botUserId) return 'self'
  if (event.subtype && event.subtype !== 'file_share') return 'subtype'
  const hasText = (event.text ?? '').trim().length > 0
  if (!hasText && !(event.files && event.files.length > 0)) return 'empty'
  return undefined
}

export function isThreadReply(event: Pick<SlackMessageEvent, 'ts' | 'thread_ts'>): boolean {
  return Boolean(event.thread_ts) && event.thread_ts !== event.ts
}
