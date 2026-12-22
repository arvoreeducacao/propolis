import { getBoard } from '../domain/boards.js'
import { getPerson } from '../domain/people.js'
import { getRequest } from '../domain/requests.js'
import type { Request, RequestEvent } from '../domain/types.js'
import { notifier } from '../notify.js'
import { escapeSlackText, slackMrkdwn } from '../slack/text.js'
import { shouldNotifyReply } from './decisions.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { isRotationReason, takeFromRotation } from './rotation.js'

const SUMMARY_CHARS = 280
const FAILURE_REPEAT_MS = 60 * 60_000
const answerNotifiedAt = new Map<string, number>()

function oneLine(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

function baseUrlOf(baseUrl: string): string {
  return baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl
}

async function linksOf(request: Request, baseUrl: string): Promise<string> {
  const thread = await notifier()
    .threadLink(request.id)
    .catch(() => undefined)
  return messages().links(`${baseUrlOf(baseUrl)}/r/${request.id}`, thread)
}

function personLabel(personId: string | undefined, mention: boolean): string | undefined {
  if (!personId) return undefined
  const person = getPerson(personId)
  if (mention && person?.slackUserId) return `<@${person.slackUserId}>`
  return escapeSlackText(person?.name ?? personId)
}

function briefOf(request: Request): string | undefined {
  const text = oneLine(request.description || request.summary, SUMMARY_CHARS)
  return text && text !== request.title ? slackMrkdwn(text) : undefined
}

function newOwnerOf(event: RequestEvent): string | undefined {
  if (event.name === 'request.created') return event.request.ownerId
  if (event.name === 'request.assigned') return event.activity?.data.to as string | undefined
  return undefined
}

export async function notifyOwnerOfAssignment(event: RequestEvent, baseUrl: string): Promise<boolean> {
  const ownerId = newOwnerOf(event)
  const request = getRequest(event.request.id) ?? event.request
  if (!ownerId || ownerId !== request.ownerId || ownerId === event.actorId) return false
  if (isRotationReason(event.activity?.data.reason)) return false
  if (request.stage === 'done') return false
  if (getBoard(request.boardId)?.settings.rules.notifyOwnerOnAssign === false) return false
  const text = messages().assignedToYou({
    id: request.id,
    title: escapeSlackText(request.title),
    requester: personLabel(request.requesterId, false),
    brief: briefOf(request),
    links: await linksOf(request, baseUrl),
  })
  await notifier().sendDirectMessage(ownerId, text)
  return true
}

export async function notifyRequesterOfAnswer(
  event: RequestEvent,
  baseUrl: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (event.name !== 'request.commented') return false
  const { request, activity } = event
  if (activity?.voice === 'requester') {
    answerNotifiedAt.delete(request.id)
    return false
  }
  if (activity?.voice !== 'team' && activity?.voice !== 'agent') return false
  if (activity.actorId === request.requesterId) return false
  if (getBoard(request.boardId)?.settings.rules.notifyRequesterOnReply !== true) return false
  if (!shouldNotifyReply(answerNotifiedAt.get(request.id), nowMs)) return false
  answerNotifiedAt.set(request.id, nowMs)
  await notifier().sendDirectMessage(
    request.requesterId,
    messages().answerNotice(request.id, `${baseUrlOf(baseUrl)}/r/${request.id}`),
  )
  return true
}

export function resetAnswerDebounce(): void {
  answerNotifiedAt.clear()
}

export async function announceHandoff(event: RequestEvent, baseUrl: string): Promise<boolean> {
  if (event.name !== 'request.handed_off') return false
  const request = getRequest(event.request.id) ?? event.request
  const data = event.activity?.data ?? {}
  const title = escapeSlackText(oneLine(String(data.title ?? request.title), 160))
  const diagnosis = slackMrkdwn(oneLine(String(data.diagnosis ?? ''), 600))
  const links = await linksOf(request, baseUrl)
  if (!request.ownerId || request.ownerId === event.actorId) return false
  await notifier().sendDirectMessage(
    request.ownerId,
    messages().handoffToOwner({ id: request.id, title, diagnosis, links }),
  )
  return true
}

export async function reportAgentFailure(
  requestId: string,
  reason: string,
  baseUrl: string,
  now: Date = new Date(),
): Promise<boolean> {
  const request = getRequest(requestId)
  if (!request || request.stage === 'done') return false
  const board = getBoard(request.boardId)
  const last = latestMark(request.id, 'agent_failure')
  if (last && now.getTime() - new Date(last).getTime() < FAILURE_REPEAT_MS) return false
  const ownerId = request.ownerId ?? takeFromRotation(request.id, now, 'agent_failure')
  if (!ownerId) return false
  addMark(request.id, 'agent_failure', now)
  const text = messages().agentFailed({
    id: request.id,
    title: escapeSlackText(request.title),
    agent: escapeSlackText(board?.settings.agent?.name ?? ''),
    reason: escapeSlackText(oneLine(reason, 300)),
    links: await linksOf(request, baseUrl),
  })
  await notifier().sendDirectMessage(ownerId, text)
  return true
}
