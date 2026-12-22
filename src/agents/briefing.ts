import { getBoardOrThrow } from '../domain/boards.js'
import { listLines } from '../domain/field-rules.js'
import { getPerson } from '../domain/people.js'
import type { FieldChange } from '../domain/requests.js'
import { resolutionLabelOf, stageLabelOf } from '../domain/stages.js'
import type { Activity, Request, RequestEvent, RequestEventName } from '../domain/types.js'
import { eventAttachments, eventUnreadableFiles, mediaType, unreadableNote } from './attachments.js'

const EVENT_LABELS: Record<RequestEventName, string> = {
  'request.created': 'a new request was created',
  'request.assigned': 'the owner changed',
  'request.commented': 'a new message was posted',
  'request.status_changed': 'the stage changed',
  'request.handed_off': 'the request was handed off',
  'request.closed': 'the request was closed',
  'request.approval_decided': 'an approval was decided',
  'request.writes_settled': 'the changes you proposed ran',
  'request.reminder_due': 'a reminder of this board is due',
  'request.field_changed': 'a person changed a field that you follow',
}

const MAX_TEXT = 4000

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text
}

function personName(id: string | undefined): string {
  if (!id) return 'nobody'
  return getPerson(id)?.name ?? id
}

function activityLines(event: RequestEvent): string[] {
  const activity: Activity | undefined = event.activity
  if (!activity) return []
  const data = activity.data
  if (event.name === 'request.commented') {
    const text = String(data.text ?? '').trim()
    const hasFiles = eventAttachments(event).length > 0 || eventUnreadableFiles(event).length > 0
    return [
      `New message from the ${activity.voice ?? 'unknown'} side:`,
      text ? clip(text) : hasFiles ? '(no text, only files)' : '(no text and no files)',
    ]
  }
  if (event.name === 'request.status_changed' || event.name === 'request.closed') {
    const resolution = data.resolution ? ` (resolution: ${String(data.resolution)})` : ''
    return [`Stage change: ${String(data.from)} -> ${String(data.to)}${resolution}`]
  }
  if (event.name === 'request.assigned') {
    return [
      `Owner change: ${personName(data.from as string | undefined)} -> ${personName(data.to as string | undefined)}`,
    ]
  }
  if (event.name === 'request.approval_decided') {
    const decision = data.decision === 'approved' ? 'approved' : 'declined'
    return [
      `Approval ${String(data.approvalId ?? '')}: ${String(data.title ?? '')}`,
      `Decision: ${decision} by ${personName(activity.actorId)}`,
      `Subject: ${JSON.stringify(data.subject ?? {})}`,
    ]
  }
  if (event.name === 'request.writes_settled') return writeLines(activity)
  if (event.name === 'request.reminder_due') {
    const reminder = (data.reminder ?? {}) as { name?: string; date?: string; instructions?: string }
    return [
      `Reminder: ${reminder.name ?? ''}`,
      `Date on the request: ${reminder.date ?? ''}`,
      `What to do: ${reminder.instructions ?? ''}`,
    ]
  }
  if (event.name === 'request.field_changed') {
    const fields = new Map(
      getBoardOrThrow(event.request.boardId).settings.fields.map((field) => [field.key, field]),
    )
    const shown = (key: string, value: string) => {
      if (!value) return 'empty'
      const field = fields.get(key)
      const lines = field && listLines(field, value)
      if (lines) return lines.join(' | ')
      return field?.options?.find((option) => option.value === value)?.label ?? value
    }
    return [
      ...((data.changes ?? []) as FieldChange[]).map(
        ({ key, from, to }) =>
          `Field change: ${fields.get(key)?.label ?? key}: ${shown(key, from)} -> ${shown(key, to)}`,
      ),
      `Changed by: ${personName(activity.actorId)} (${activity.actorId ?? 'unknown'})`,
    ]
  }
  if (event.name === 'request.handed_off') {
    return [`Handoff title: ${String(data.title ?? '')}`, `Diagnosis: ${clip(String(data.diagnosis ?? ''))}`]
  }
  return []
}

interface WriteCallLine {
  method?: string
  path?: string
  ok?: boolean
  status?: number
  message?: string
  ran?: boolean | 'unknown'
}

function writeLines(activity: Activity): string[] {
  const data = activity.data
  const calls = Array.isArray(data.calls) ? (data.calls as WriteCallLine[]) : []
  return [
    `Changes ${String(data.proposalId ?? '')}: ${String(data.label ?? '')}`,
    `Result: ${String(data.status ?? '')}, confirmed by ${personName(activity.actorId)}`,
    ...calls.map((call, index) => {
      const target = `${index + 1}. ${call.method ?? ''} ${call.path ?? ''}`
      if (call.ran === false) return `${target}: not run`
      if (call.ran === 'unknown')
        return `${target}: may have run before the stop, check it before proposing it again`
      return `${target}: ${call.ok ? 'done' : 'failed'} (HTTP ${call.status ?? 0}) ${clip(call.message ?? '')}`
    }),
  ]
}

function fieldLines(request: Request): string[] {
  const board = getBoardOrThrow(request.boardId)
  const definitions = new Map(board.settings.fields.map((field) => [field.key, field]))
  return Object.entries(request.fields)
    .filter(([, value]) => value !== '')
    .flatMap(([key, value]) => {
      const field = definitions.get(key)
      const lines = field && listLines(field, value)
      if (!lines) return [`- ${field?.label ?? key}: ${value}`]
      return [`- ${field.label}:`, ...lines.map((line, index) => `  ${index + 1}. ${line}`)]
    })
}

function shownStage(board: Board, request: Request): string {
  const stage = stageLabelOf(board.settings, request.stage)
  const resolution = request.resolution && resolutionLabelOf(board.settings, request.resolution)
  const shown = [stage, resolution].filter(Boolean).join(', ')
  return shown ? `, shown to people as "${shown}"` : ''
}

export function buildBriefing(event: RequestEvent): string {
  const { request } = event
  const board = getBoardOrThrow(request.boardId)
  const lines = [
    `Event: ${event.name} (${EVENT_LABELS[event.name]})`,
    `Request: ${request.id}`,
    `Board: ${board.name}`,
    `Title: ${request.title}`,
    `Stage: ${request.stage}${request.resolution ? ` (${request.resolution})` : ''}${shownStage(board, request)}`,
    `Owner: ${personName(request.ownerId)}`,
    `Requester: ${personName(request.requesterId)}`,
  ]
  if (request.type) lines.push(`Type: ${request.type}`)
  lines.push(`Priority: ${request.priority}`)
  const fields = fieldLines(request)
  if (fields.length > 0) lines.push('Fields:', ...fields)
  if (request.description) lines.push('Description:', clip(request.description))
  const extra = activityLines(event)
  if (extra.length > 0) lines.push('', ...extra)
  const attachments = eventAttachments(event)
  if (attachments.length > 0) {
    lines.push('', 'Attachments:', ...attachments.map((item) => `- ${item.name} (${mediaType(item)})`))
  }
  const unreadable = eventUnreadableFiles(event)
  if (unreadable.length > 0) {
    lines.push(
      '',
      'Files shown in Slack that could not be read:',
      ...unreadable.map((file) => `- ${unreadableNote(file)}`),
    )
  }
  return lines.join('\n')
}
