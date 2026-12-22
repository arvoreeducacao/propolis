import type { Request, Voice } from '../domain/types.js'

export const MAX_TITLE_LENGTH = 80

export interface SlackFile {
  id?: string
  name?: string
  url_private?: string
  mimetype?: string
  size?: number
  file_access?: string
  mode?: string
  filetype?: string
  subject?: string
  plain_text?: string
  preview_plain_text?: string
  from?: SlackEmailAddress[]
}

export interface SlackEmailAddress {
  address?: string
  name?: string
  original?: string
}

export interface SlackBlockText {
  type?: string
  text?: string
}

export interface SlackBlockElement {
  type?: string
  text?: SlackBlockText | string
  url?: string
}

export interface SlackBlock {
  type?: string
  text?: SlackBlockText
  fields?: SlackBlockText[]
  elements?: SlackBlockElement[]
  image_url?: string
  alt_text?: string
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
  blocks?: SlackBlock[]
}

export interface MentionCandidate {
  name: string
  slackUserId?: string
  otherNames?: string[]
}

export function titleFromText(text: string, fallback: string, max = MAX_TITLE_LENGTH): string {
  const first = text
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^\*([^*]+)\*$/, '$1')
        .trim(),
    )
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

const SLACK_LINK = /<(https?:\/\/[^\s<>|]+)(?:\|([^<>]*))?>/g
const CUT_LINK = /<https?:\/\/[^<>]*…$/

export function slackMrkdwn(text: string): string {
  const source = text.replace(CUT_LINK, '…')
  let output = ''
  let last = 0
  for (const match of source.matchAll(SLACK_LINK)) {
    const label = match[2]?.trim()
    output += escapeSlackText(source.slice(last, match.index))
    output += label ? `<${match[1]}|${escapeSlackText(label)}>` : `<${match[1]}>`
    last = match.index + match[0].length
  }
  return output + escapeSlackText(source.slice(last))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function candidateNames(person: MentionCandidate): string[] {
  const names = new Map<string, string>()
  for (const raw of [person.name, ...(person.otherNames ?? [])]) {
    const name = raw.normalize('NFC').trim()
    if (name.length > 0 && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
  }
  return [...names.values()]
}

function firstWord(name: string): string {
  return name.split(/\s+/)[0] as string
}

export function convertMentions(
  text: string,
  people: MentionCandidate[],
  directory: MentionCandidate[] = [],
): string {
  type Owners = Map<string, { alias: string; ids: Set<string> }>
  const claim = (target: Owners, alias: string, id: string) => {
    const key = alias.toLowerCase()
    const entry = target.get(key) ?? { alias, ids: new Set<string>() }
    entry.ids.add(id)
    target.set(key, entry)
  }
  const known = people.filter((person) => person.slackUserId)
  const fullNames: Owners = new Map()
  const firstNames: Owners = new Map()
  const directoryNames: Owners = new Map()
  for (const person of known)
    for (const name of candidateNames(person)) {
      claim(fullNames, name, person.slackUserId as string)
      const first = firstWord(name)
      if (first.toLowerCase() !== name.toLowerCase()) claim(firstNames, first, person.slackUserId as string)
    }
  for (const member of directory.filter((candidate) => candidate.slackUserId))
    for (const name of candidateNames(member)) claim(directoryNames, name, member.slackUserId as string)
  const owners: Owners = new Map()
  for (const layer of [fullNames, firstNames, directoryNames])
    for (const [key, entry] of layer) if (!owners.has(key)) owners.set(key, entry)
  const source = text.normalize('NFC')
  const lower = source.toLowerCase()
  const aliases = [...owners.entries()]
    .filter(([key, entry]) => entry.ids.size === 1 && lower.includes(`@${key}`))
    .map(([, entry]) => ({ alias: entry.alias, slackUserId: [...entry.ids][0] as string }))
    .sort((a, b) => b.alias.length - a.alias.length)
  let output = source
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

export function mentionsUser(text: string | undefined, slackUserId: string | undefined): boolean {
  return Boolean(slackUserId && text && extractMentionIds(text).includes(slackUserId))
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

function elementText(value: SlackBlockText | string | undefined): string {
  if (typeof value === 'string') return value
  return value?.text ?? ''
}

export function blocksText(blocks: SlackBlock[] | undefined): string {
  const parts: string[] = []
  for (const block of blocks ?? []) {
    if (block.type === 'section' || block.type === 'header') {
      const text = [elementText(block.text), ...(block.fields ?? []).map((field) => field.text ?? '')]
        .filter((part) => part.trim().length > 0)
        .join('\n')
      if (text.trim()) parts.push(text)
    } else if (block.type === 'context') {
      const text = (block.elements ?? [])
        .map((element) => (element.type === 'image' ? '' : elementText(element.text)))
        .filter((part) => part.trim().length > 0)
        .join(' ')
      if (text.trim()) parts.push(text)
    } else if (block.type === 'actions') {
      const links = (block.elements ?? [])
        .filter((element) => element.url)
        .map((element) => `<${element.url}|${elementText(element.text) || element.url}>`)
      if (links.length > 0) parts.push(links.join('\n'))
    }
  }
  return parts.join('\n\n')
}

export function blockImages(blocks: SlackBlock[] | undefined): { name: string; url: string }[] {
  return (blocks ?? [])
    .filter((block) => block.type === 'image' && block.image_url)
    .map((block) => ({ name: block.alt_text || 'image', url: block.image_url as string }))
}

export function isAcceptedBotPost(event: SlackMessageEvent, acceptedBots: readonly string[]): boolean {
  if (isThreadReply(event)) return false
  if (!event.bot_id && event.subtype !== 'bot_message') return false
  return [event.user, event.bot_id].some((id) => id !== undefined && acceptedBots.includes(id))
}

export function isAppReply(event: SlackMessageEvent): boolean {
  return isThreadReply(event) && Boolean(event.bot_id && event.user) && event.subtype !== 'bot_message'
}

export function isEmailFile(file: SlackFile): boolean {
  return file.mode === 'email' || file.filetype === 'email'
}

export function emailFileOf(event: Pick<SlackMessageEvent, 'files'>): SlackFile | undefined {
  return event.files?.find(isEmailFile)
}

export function isEmailPost(event: SlackMessageEvent): boolean {
  return !isThreadReply(event) && emailFileOf(event) !== undefined
}

const REPLY_PREFIX = /^\s*((re|res|fw|fwd|enc|tr)\s*:\s*)+/i

export function emailSubject(subject: string | undefined): string {
  return (subject ?? '').replace(REPLY_PREFIX, '').trim()
}

export function emailSender(file: SlackFile): { address?: string; name?: string } {
  const sender = file.from?.[0]
  const address = sender?.address?.trim().toLowerCase() || undefined
  const name = sender?.name?.trim() || undefined
  return { address, name }
}

export type IgnoreReason = 'bot' | 'self' | 'no_user' | 'subtype' | 'empty'

export function ignoreReason(
  event: SlackMessageEvent,
  botUserId: string | undefined,
  options: { acceptBot?: boolean; acceptEmail?: boolean } = {},
): IgnoreReason | undefined {
  if (options.acceptEmail === true && isEmailPost(event)) return undefined
  const acceptBot = options.acceptBot === true
  if (event.bot_id && !acceptBot) return 'bot'
  if (!event.user) return 'no_user'
  if (botUserId && event.user === botUserId) return 'self'
  const allowedSubtype =
    event.subtype === undefined ||
    event.subtype === 'file_share' ||
    (event.subtype === 'thread_broadcast' && isThreadReply(event)) ||
    (acceptBot && event.subtype === 'bot_message')
  if (!allowedSubtype) return 'subtype'
  const hasText = (event.text ?? '').trim().length > 0 || blocksText(event.blocks).trim().length > 0
  if (!hasText && !(event.files && event.files.length > 0)) return 'empty'
  return undefined
}

export function quoteForSlack(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

export function isThreadReply(event: Pick<SlackMessageEvent, 'ts' | 'thread_ts'>): boolean {
  return Boolean(event.thread_ts) && event.thread_ts !== event.ts
}
