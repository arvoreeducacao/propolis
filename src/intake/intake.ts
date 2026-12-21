import { getBoard, listBoards } from '../domain/boards.js'
import { DATE_FORMAT_HINT, isDateValue } from '../domain/dates.js'
import { upsertNamedPerson } from '../domain/people.js'
import {
  createRequest,
  createRequestOnce,
  type ExternalReference,
  findRequestByExternalReference,
} from '../domain/requests.js'
import type { Board, BoardIntake, FieldDefinition, Request } from '../domain/types.js'
import { notifier } from '../notify.js'
import { messages } from '../rules/i18n.js'
import { escapeSlackText, titleFromText } from '../slack/text.js'

export const MAX_VALUE_LENGTH = 4000
export const MAX_LIST_ITEMS = 20
export const MAX_KEYS = 40

export interface FieldIssue {
  field: string
  error: string
}

export type IntakeValues = Map<string, string | string[]>

export interface IntakeResult {
  created: boolean
  id: string
  url: string
  channel?: string
  ts?: string
}

export class IntakeError extends Error {
  constructor(
    readonly status: 400 | 404 | 502,
    readonly code: string,
    readonly issues: FieldIssue[] = [],
  ) {
    super(code)
  }
}

export function findIntake(boardId: string, key: string): { board: Board; intake: BoardIntake } | undefined {
  const board = getBoard(boardId)
  const intake = board?.settings.intakes?.find((candidate) => candidate.key === key)
  return board && intake ? { board, intake } : undefined
}

export function findIntakeByPath(path: string): { board: Board; intake: BoardIntake } | undefined {
  for (const board of listBoards()) {
    const intake = board.settings.intakes?.find((candidate) => candidate.path === path)
    if (intake) return { board, intake }
  }
  return undefined
}

export function intakePersonId(board: Board, intake: BoardIntake): string {
  return `intake:${board.id}:${intake.key}`
}

function normalizeValue(key: string, value: unknown, issues: FieldIssue[]): string | string[] | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = String(value).trim()
    if (text.length > MAX_VALUE_LENGTH) {
      issues.push({ field: key, error: `must have at most ${MAX_VALUE_LENGTH} characters` })
      return undefined
    }
    return text.length > 0 ? text : undefined
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_LIST_ITEMS) {
      issues.push({ field: key, error: `must have at most ${MAX_LIST_ITEMS} items` })
      return undefined
    }
    const items: string[] = []
    for (const item of value) {
      if (typeof item !== 'string' && typeof item !== 'number') {
        issues.push({ field: key, error: 'must be a list of text' })
        return undefined
      }
      const text = String(item).trim()
      if (text.length > MAX_VALUE_LENGTH) {
        issues.push({ field: key, error: `items must have at most ${MAX_VALUE_LENGTH} characters` })
        return undefined
      }
      if (text.length > 0) items.push(text)
    }
    return items.length > 0 ? items : undefined
  }
  issues.push({ field: key, error: 'must be text or a list of text' })
  return undefined
}

function flatten(value: string | string[]): string {
  return Array.isArray(value) ? value.join(', ') : value
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function selectValue(definition: FieldDefinition, raw: string): string | undefined {
  const wanted = fold(raw)
  return definition.options?.find((option) => fold(option.value) === wanted || fold(option.label) === wanted)
    ?.value
}

export interface ParsedIntake {
  values: IntakeValues
  fields: Record<string, string>
  title: string
  reference?: string
}

export function parseIntakeBody(board: Board, intake: BoardIntake, body: unknown): ParsedIntake {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new IntakeError(400, 'invalid_body', [{ field: 'body', error: 'must be a JSON object' }])
  }
  const entries = Object.entries(body as Record<string, unknown>)
  if (entries.length > MAX_KEYS) {
    throw new IntakeError(400, 'invalid_body', [
      { field: 'body', error: `must have at most ${MAX_KEYS} keys` },
    ])
  }
  const issues: FieldIssue[] = []
  const values: IntakeValues = new Map()
  for (const [key, raw] of entries) {
    const value = normalizeValue(key, raw, issues)
    if (value !== undefined) values.set(key, value)
  }
  const requiredKeys = new Set([intake.title, ...(intake.required ?? [])])
  if (intake.reference) requiredKeys.add(intake.reference)
  for (const key of requiredKeys) {
    if (!values.has(key) && !issues.some((issue) => issue.field === key)) {
      issues.push({ field: key, error: 'required' })
    }
  }
  const fields: Record<string, string> = {}
  const definitions = new Map(board.settings.fields.map((field) => [field.key, field]))
  for (const [fieldKey, bodyKey] of Object.entries(intake.fields ?? {})) {
    const value = values.get(bodyKey)
    const definition = definitions.get(fieldKey)
    if (value === undefined || !definition) continue
    const text = flatten(value)
    if (definition.kind === 'select') {
      const option = selectValue(definition, text)
      if (!option) {
        const allowed = (definition.options ?? []).map((candidate) => candidate.value).join(', ')
        issues.push({ field: bodyKey, error: `must be one of: ${allowed}` })
        continue
      }
      fields[fieldKey] = option
    } else if (definition.kind === 'date' && !isDateValue(text)) {
      issues.push({ field: bodyKey, error: `must be a date as ${DATE_FORMAT_HINT}` })
    } else {
      fields[fieldKey] = text
    }
  }
  if (issues.length > 0) throw new IntakeError(400, 'invalid_body', issues)
  const reference = intake.reference ? flatten(values.get(intake.reference) as string | string[]) : undefined
  return {
    values,
    fields,
    title: titleFromText(flatten(values.get(intake.title) as string | string[]), intake.name),
    reference,
  }
}

function labelOf(intake: BoardIntake, key: string): string {
  return intake.labels?.[key] ?? key
}

function displayValue(board: Board, intake: BoardIntake, key: string, value: string | string[]): string {
  const fieldKey = Object.entries(intake.fields ?? {}).find(([, bodyKey]) => bodyKey === key)?.[0]
  const definition = board.settings.fields.find((field) => field.key === fieldKey)
  if (definition?.kind === 'select') {
    const option = selectValue(definition, flatten(value))
    const label = definition.options?.find((candidate) => candidate.value === option)?.label
    if (label) return label
  }
  return flatten(value)
}

export function intakeDescription(board: Board, intake: BoardIntake, values: IntakeValues): string {
  const lines = [...values.entries()].map(
    ([key, value]) => `${labelOf(intake, key)}: ${displayValue(board, intake, key, value)}`,
  )
  return [intake.note?.trim(), lines.join('\n')].filter((part) => part && part.length > 0).join('\n\n')
}

export function intakeSlackText(board: Board, intake: BoardIntake, values: IntakeValues): string {
  const lines = [...values.entries()].map(
    ([key, value]) =>
      `*${escapeSlackText(labelOf(intake, key))}:* ${escapeSlackText(displayValue(board, intake, key, value))}`,
  )
  return [messages().intakeOpened(escapeSlackText(intake.name)), ...lines].join('\n')
}

function resultOf(request: Request, created: boolean, baseUrl: string): IntakeResult {
  return {
    created,
    id: request.id,
    url: `${baseUrl}/r/${request.id}`,
    ...(request.slack ? { channel: request.slack.channel, ts: request.slack.threadTs } : {}),
  }
}

const inFlight = new Map<string, Promise<IntakeResult>>()

async function open(
  board: Board,
  intake: BoardIntake,
  parsed: ParsedIntake,
  reference: ExternalReference | undefined,
  baseUrl: string,
): Promise<IntakeResult> {
  const channel = board.settings.inputs.slackChannelId
  let threadTs: string | undefined
  if (channel) {
    try {
      threadTs = await notifier().postToChannel({
        channel,
        text: intakeSlackText(board, intake, parsed.values),
        boardId: board.id,
      })
    } catch (error) {
      console.error(
        'intake could not post to the board channel',
        error instanceof Error ? error.message : error,
      )
      throw new IntakeError(502, 'channel_unavailable')
    }
  }
  const requester = upsertNamedPerson({ id: intakePersonId(board, intake), name: intake.name })
  const input = {
    boardId: board.id,
    title: parsed.title,
    description: intakeDescription(board, intake, parsed.values),
    type: intake.type,
    fields: parsed.fields,
    requesterId: requester.id,
    slack: channel && threadTs ? { channel, threadTs, source: 'board' as const } : undefined,
    origin: 'api' as const,
  }
  const { request, created } = reference
    ? createRequestOnce({ ...input, externalReference: reference })
    : { request: createRequest(input), created: true }
  if (created && channel && threadTs) {
    const url = `${baseUrl}/r/${request.id}`
    await notifier()
      .postToChannel({
        channel,
        text: messages().requestCreated(request.id, url),
        threadTs,
        boardId: board.id,
      })
      .catch((error) => console.error('intake could not confirm in the thread', error))
  }
  return resultOf(request, created, baseUrl)
}

export async function openIntakeRequest(
  board: Board,
  intake: BoardIntake,
  body: unknown,
  baseUrl: string,
): Promise<IntakeResult> {
  const parsed = parseIntakeBody(board, intake, body)
  const reference = parsed.reference
    ? { origin: `intake:${board.id}:${intake.key}`, reference: parsed.reference }
    : undefined
  if (!reference) return open(board, intake, parsed, undefined, baseUrl)
  const existing = findRequestByExternalReference(reference)
  if (existing) return resultOf(existing, false, baseUrl)
  const key = `${reference.origin}:${reference.reference}`
  const pending = inFlight.get(key)
  if (pending) return pending.then((result) => ({ ...result, created: false }))
  const work = open(board, intake, parsed, reference, baseUrl).finally(() => inFlight.delete(key))
  inFlight.set(key, work)
  return work
}
