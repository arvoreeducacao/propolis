import { z } from 'zod'
import { database } from '../db/database.js'
import { ensureNextNumberAbove, getBoardOrThrow } from '../domain/boards.js'
import { personIdForSlackUser } from '../domain/people.js'
import { getRequest, listActivities, saveImportedRequest } from '../domain/requests.js'
import type { Activity, Priority, Request, Resolution, Stage, Voice } from '../domain/types.js'

const text = z.string().nullish()

const exportSchema = z.object({
  schemaVersion: z.literal(1),
  requests: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      summary: text,
      description: text,
      status: z.string(),
      classification: z
        .object({
          type: text,
          product: text,
          area: text,
          priority: text,
          platform: text,
        })
        .nullish(),
      requester: z.string(),
      assignee: text,
      slack: z
        .object({
          channel: text,
          threadTs: text,
          threadKey: text,
          source: z.enum(['dm', 'canal']).nullish(),
        })
        .nullish(),
      createdAt: z.string(),
      updatedAt: z.string(),
      resolvedAt: text,
      reopenedAt: text,
      duplicateOf: text,
      conversation: z
        .array(
          z.object({
            at: z.string(),
            voice: z.enum(['person', 'agent', 'team']),
            author: text,
            text: z.string(),
            notForAgent: z.boolean().nullish(),
            edited: z.boolean().nullish(),
            attachments: z.array(z.object({ url: z.string(), name: text, mimetype: text })).nullish(),
          }),
        )
        .nullish(),
      internalComments: z.array(z.object({ at: z.string(), author: text, text: z.string() })).nullish(),
      statusChanges: z
        .array(z.object({ at: z.string(), from: text, to: z.string(), author: text }))
        .nullish(),
      pullRequests: z
        .array(
          z.object({
            url: z.string(),
            repository: text,
            number: z.number().nullish(),
            linkedAt: z.string(),
            linkedBy: text,
          }),
        )
        .nullish(),
      engineeringHandoff: z
        .object({
          at: z.string(),
          title: text,
          ask: text,
          investigation: text,
          diagnosis: text,
          prompt: text,
          stage: text,
        })
        .nullish(),
    }),
  ),
})

export type LegacyExport = z.infer<typeof exportSchema>
export type LegacyRequest = LegacyExport['requests'][number]

interface StageOutcome {
  stage: Stage
  resolution?: Resolution
}

const STATUS_MAP: Record<string, StageOutcome> = {
  coletando_info: { stage: 'new' },
  investigando: { stage: 'investigating' },
  escalado: { stage: 'investigating' },
  em_progresso: { stage: 'doing' },
  aguardando_pr: { stage: 'doing' },
  on_hold: { stage: 'doing' },
  aguardando_resposta: { stage: 'waiting_requester' },
  aguardando_confirmacao: { stage: 'waiting_requester' },
  resolvido: { stage: 'done', resolution: 'resolved' },
  cancelado: { stage: 'done', resolution: 'canceled' },
}

const PRIORITIES: Priority[] = ['high', 'medium', 'low']
const VOICES: Record<'person' | 'agent' | 'team', Voice> = {
  person: 'requester',
  agent: 'agent',
  team: 'team',
}
const SLACK_USER = /^[UW][A-Z0-9]{2,}$/

export function parseLegacyExport(raw: unknown): LegacyExport {
  return exportSchema.parse(raw)
}

export function mapStatus(status: string | null | undefined, duplicateOf?: string | null): StageOutcome {
  const mapped = STATUS_MAP[status ?? '']
  if (!mapped) throw new Error(`unknown status: ${status}`)
  if (mapped.stage === 'done' && duplicateOf) return { stage: 'done', resolution: 'duplicate' }
  return mapped
}

function mapStatusLoose(
  status: string | null | undefined,
  duplicateOf?: string | null,
): StageOutcome | undefined {
  return STATUS_MAP[status ?? ''] ? mapStatus(status, duplicateOf) : undefined
}

export function numberFromId(id: string, prefix: string): number {
  if (!id.startsWith(prefix)) throw new Error(`id ${id} does not start with ${prefix}`)
  const digits = id.slice(prefix.length)
  if (!/^\d+$/.test(digits)) throw new Error(`id ${id} has no numeric part`)
  return Number(digits)
}

function personFor(value: string | null | undefined): string | undefined {
  return value && SLACK_USER.test(value) ? personIdForSlackUser(value) : undefined
}

function iso(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error(`invalid date: ${value}`)
  return date.toISOString()
}

type DraftActivity = Omit<Activity, 'id' | 'requestId'>

export interface MappedRequest {
  request: Request
  activities: DraftActivity[]
}

export function mapLegacyRequest(source: LegacyRequest, prefix: string, boardId: string): MappedRequest {
  const number = numberFromId(source.id, prefix)
  const outcome = mapStatus(source.status, source.duplicateOf)
  const classification = source.classification ?? undefined
  const fields: Record<string, string> = {}
  for (const key of ['product', 'area', 'platform'] as const) {
    const value = classification?.[key]
    if (value) fields[key] = value
  }
  const priority = PRIORITIES.find((candidate) => candidate === classification?.priority?.toLowerCase())
  const requesterId = personIdForSlackUser(source.requester)
  const createdAt = iso(source.createdAt)
  const updatedAt = iso(source.updatedAt)
  const closed = outcome.stage === 'done'

  const draft: { order: number; activity: DraftActivity }[] = []
  let order = 0
  const push = (activity: DraftActivity): void => {
    draft.push({ order: order++, activity })
  }

  push({
    kind: 'created',
    at: createdAt,
    actorId: requesterId,
    voice: 'requester',
    origin: 'import',
    data: { title: source.title },
  })
  for (const message of source.conversation ?? []) {
    push({
      kind: 'message',
      at: iso(message.at),
      actorId: VOICES[message.voice] === 'requester' ? requesterId : personFor(message.author),
      voice: VOICES[message.voice],
      origin: 'import',
      data: {
        text: message.text,
        attachments: (message.attachments ?? []).map((item) => ({
          url: item.url,
          name: item.name ?? item.url,
          mimetype: item.mimetype ?? undefined,
        })),
        author: message.author ?? undefined,
        notForAgent: message.notForAgent ?? undefined,
        edited: message.edited ?? undefined,
      },
    })
  }
  for (const note of source.internalComments ?? []) {
    push({
      kind: 'internal_note',
      at: iso(note.at),
      actorId: personFor(note.author),
      origin: 'import',
      data: { text: note.text, author: note.author ?? undefined },
    })
  }
  for (const change of source.statusChanges ?? []) {
    const to = mapStatusLoose(change.to, source.duplicateOf)
    if (!to) continue
    const from = mapStatusLoose(change.from, source.duplicateOf)
    push({
      kind: 'stage_changed',
      at: iso(change.at),
      actorId: personFor(change.author),
      origin: 'import',
      data: {
        from: from?.stage,
        to: to.stage,
        resolution: to.resolution,
        legacyFrom: change.from ?? undefined,
        legacyTo: change.to,
        duplicateOf: to.resolution === 'duplicate' ? source.duplicateOf : undefined,
      },
    })
  }
  for (const pull of source.pullRequests ?? []) {
    push({
      kind: 'pull_request',
      at: iso(pull.linkedAt),
      actorId: personFor(pull.linkedBy),
      origin: 'import',
      data: { url: pull.url, repository: pull.repository ?? undefined, number: pull.number ?? undefined },
    })
  }
  const handoff = source.engineeringHandoff
  if (handoff) {
    push({
      kind: 'handoff',
      at: iso(handoff.at),
      origin: 'import',
      data: {
        title: handoff.title ?? source.title,
        ask: handoff.ask ?? undefined,
        investigation: handoff.investigation ?? undefined,
        diagnosis: handoff.diagnosis ?? '',
        prompt: handoff.prompt ?? undefined,
        stage: handoff.stage ?? undefined,
      },
    })
  }
  const activities = draft
    .sort((a, b) =>
      a.activity.at < b.activity.at ? -1 : a.activity.at > b.activity.at ? 1 : a.order - b.order,
    )
    .map((entry) => entry.activity)

  const messages = activities.filter((activity) => activity.kind === 'message')
  const lastMessage = messages[messages.length - 1]
  const lastChange = [...activities].reverse().find((activity) => activity.kind === 'stage_changed')
  const closedAt = closed ? iso(source.resolvedAt ?? source.updatedAt) : undefined

  const request: Request = {
    id: source.id,
    boardId,
    number,
    title: source.title,
    summary: source.summary || source.title,
    description: source.description ?? '',
    stage: outcome.stage,
    resolution: outcome.resolution,
    type: classification?.type ?? undefined,
    priority: priority ?? 'medium',
    fields,
    requesterId,
    ownerId: source.assignee ? personIdForSlackUser(source.assignee) : undefined,
    slack:
      source.slack?.channel && source.slack.threadTs
        ? {
            channel: source.slack.channel,
            threadTs: source.slack.threadTs,
            source: source.slack.source === 'dm' ? 'dm' : 'channel',
          }
        : undefined,
    stageSince: lastChange?.at ?? createdAt,
    lastVoice: lastMessage?.voice ?? 'requester',
    lastVoiceAt: lastMessage?.at ?? createdAt,
    createdAt,
    updatedAt,
    closedAt,
  }
  return { request, activities }
}

export interface ImportReport {
  total: number
  open: number
  closed: number
  imported: number
  skipped: number
  failed: { id: string; error: string }[]
  verified: boolean
  mismatches: string[]
}

export function importLegacyExport(
  data: LegacyExport,
  options: { boardId: string; prefix: string },
): ImportReport {
  const board = getBoardOrThrow(options.boardId)
  if (board.prefix !== options.prefix) {
    throw new Error(`prefix ${options.prefix} does not match board prefix ${board.prefix}`)
  }
  const report: ImportReport = {
    total: data.requests.length,
    open: 0,
    closed: 0,
    imported: 0,
    skipped: 0,
    failed: [],
    verified: false,
    mismatches: [],
  }
  const expected = new Map<string, { stage: Stage; activities: number }>()
  const seen = new Set<string>()
  for (const source of data.requests) {
    try {
      const outcome = mapStatus(source.status, source.duplicateOf)
      if (outcome.stage === 'done') report.closed += 1
      else report.open += 1
      if (seen.has(source.id) || getRequest(source.id)) {
        report.skipped += 1
        ensureNextNumberAbove(board.id, numberFromId(source.id, options.prefix))
        seen.add(source.id)
        continue
      }
      seen.add(source.id)
      const mapped = mapLegacyRequest(source, options.prefix, board.id)
      saveImportedRequest(mapped.request, mapped.activities)
      ensureNextNumberAbove(board.id, mapped.request.number)
      expected.set(source.id, { stage: mapped.request.stage, activities: mapped.activities.length })
      report.imported += 1
    } catch (error) {
      report.failed.push({ id: source.id, error: error instanceof Error ? error.message : String(error) })
    }
  }
  verify(data, board.id, options.prefix, expected, report)
  return report
}

function verify(
  data: LegacyExport,
  boardId: string,
  prefix: string,
  expected: Map<string, { stage: Stage; activities: number }>,
  report: ImportReport,
): void {
  const failedIds = new Set(report.failed.map((entry) => entry.id))
  for (const source of data.requests) {
    if (failedIds.has(source.id)) continue
    const stored = getRequest(source.id)
    if (!stored || stored.boardId !== boardId) {
      report.mismatches.push(`${source.id}: missing after import`)
      continue
    }
    const wanted = expected.get(source.id)
    if (!wanted) continue
    if (stored.stage !== wanted.stage) report.mismatches.push(`${source.id}: stage ${stored.stage}`)
    const count = listActivities(source.id).length
    if (count !== wanted.activities) {
      report.mismatches.push(`${source.id}: ${count} activities, expected ${wanted.activities}`)
    }
  }
  const unique = new Set(data.requests.map((source) => source.id)).size
  const row = database()
    .prepare('SELECT COUNT(*) AS count FROM requests WHERE board_id = ?')
    .get(boardId) as { count: number }
  if (row.count < unique - failedIds.size)
    report.mismatches.push(`board holds ${row.count} requests, file has ${unique}`)
  const numbers = database().prepare('SELECT next_number FROM boards WHERE id = ?').get(boardId) as {
    next_number: number
  }
  const highest = Math.max(
    0,
    ...data.requests
      .filter((source) => !failedIds.has(source.id))
      .map((source) => numberFromId(source.id, prefix)),
  )
  if (numbers.next_number <= highest)
    report.mismatches.push('next request number is not above the highest imported')
  report.verified = report.mismatches.length === 0 && report.failed.length === 0
}
