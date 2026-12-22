import { isSlackFileUrl, mediaType } from '../agents/attachments.js'
import { isDateValue } from '../domain/dates.js'
import { readList } from '../domain/field-rules.js'
import type { Attachment, Board, Person, Request } from '../domain/types.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import type { CardMessages } from './messages.js'
import { convertMentions, escapeSlackText, type MentionCandidate, slackMrkdwn } from './text.js'

export const MAX_CARD_IMAGES = 5

const HEADER_LIMIT = 150
const FIELD_LIMIT = 2000
const SECTION_LIMIT = 3000
const FIELDS_PER_SECTION = 10
const CARD_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export type Block = Record<string, unknown>

export interface CardInput {
  request: Request
  board: Board
  messages: CardMessages
  baseUrl: string
  people: MentionCandidate[]
  personById(id: string): Person | undefined
}

export interface RequestCard {
  text: string
  blocks: Block[]
}

function cut(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

function personLabel(personId: string, personById: CardInput['personById']): string {
  const person = personById(personId)
  if (person?.slackUserId) return `<@${person.slackUserId}>`
  return escapeSlackText(person?.name ?? personId)
}

function labeled(label: string, value: string): Block {
  return { type: 'mrkdwn', text: cut(`*${escapeSlackText(label)}*\n${value}`, FIELD_LIMIT) }
}

function fieldValue(input: CardInput, key: string, raw: string): string | undefined {
  const definition = (input.board.settings.fields ?? []).find((field) => field.key === key)
  if (!definition || raw.trim().length === 0) return undefined
  if (definition.kind === 'select') {
    const label = definition.options?.find((option) => option.value === raw)?.label
    return escapeSlackText(label ?? raw)
  }
  if (definition.kind === 'person') return personLabel(raw, input.personById)
  if (definition.kind === 'list') return String(readList(raw)?.length ?? 0)
  if (definition.kind === 'date' && isDateValue(raw)) {
    const [year, month, day] = raw.split('-') as [string, string, string]
    return ruleMessages().shortDate(day, month, year)
  }
  return escapeSlackText(raw)
}

export function cardImages(request: Request): Attachment[] {
  return (request.attachments ?? [])
    .filter((file) => isSlackFileUrl(file.url) && CARD_IMAGE_TYPES.has(mediaType(file)))
    .slice(0, MAX_CARD_IMAGES)
}

function chunk<T>(items: T[], size: number): T[][] {
  const groups: T[][] = []
  for (let index = 0; index < items.length; index += size) groups.push(items.slice(index, index + size))
  return groups
}

export function requestCard(input: CardInput, options: { images: Attachment[] }): RequestCard {
  const { request, board, messages } = input
  const baseUrl = input.baseUrl.endsWith('/') ? input.baseUrl.slice(0, -1) : input.baseUrl
  const url = `${baseUrl}/r/${encodeURIComponent(request.id)}`
  const heading = `${request.id} · ${request.title}`
  const facts: Block[] = [labeled(messages.requester, personLabel(request.requesterId, input.personById))]
  const type = request.type
    ? (board.settings.types ?? []).find((candidate) => candidate.key === request.type)
    : undefined
  if (request.type) facts.push(labeled(messages.type, escapeSlackText(type?.label ?? request.type)))
  for (const field of board.settings.fields ?? []) {
    const value = fieldValue(input, field.key, request.fields?.[field.key] ?? '')
    if (value) facts.push(labeled(field.label, value))
  }
  const blocks: Block[] = [
    { type: 'header', text: { type: 'plain_text', text: cut(heading, HEADER_LIMIT), emoji: true } },
    ...chunk(facts, FIELDS_PER_SECTION).map((fields) => ({ type: 'section', fields })),
  ]
  const description = request.description.trim()
  if (description) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: cut(convertMentions(slackMrkdwn(description), input.people), SECTION_LIMIT),
      },
    })
  }
  for (const image of options.images) {
    blocks.push({
      type: 'image',
      slack_file: { url: image.url },
      alt_text: cut(image.name, HEADER_LIMIT),
    })
  }
  blocks.push(
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          action_id: 'propolis_open_request',
          text: { type: 'plain_text', text: messages.open, emoji: true },
          url,
          style: 'primary',
        },
      ],
    },
    { type: 'context', elements: [{ type: 'mrkdwn', text: messages.replyHint }] },
  )
  return { text: escapeSlackText(heading), blocks }
}
