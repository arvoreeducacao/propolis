import { getBoard } from '../domain/boards.js'
import { getPerson } from '../domain/people.js'
import { getRequest, listActivities, listRequests } from '../domain/requests.js'
import type { Activity, Board, Request, RequestEvent } from '../domain/types.js'
import { notifier } from '../notify.js'
import { escapeSlackText, slackMrkdwn } from '../slack/text.js'
import { inWorkWindow, shouldNotifyReply } from './decisions.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { isRotationReason, takeFromRotation } from './rotation.js'
import { isSpendingLimit, recordSpendingLimit } from './spending-limit.js'
import { localParts } from './time.js'

const SUMMARY_CHARS = 280
const FAILURE_REPEAT_MS = 60 * 60_000
const TOGETHER_MS = 2 * 60_000
const MAX_DIGEST_LINES = 15
const DIGEST_MARK = 'handoff_digest'

export type RequesterNews = 'answered' | 'closed'

export interface NewsTracker<News extends string> {
  forget(requestId: string): void
  clear(): void
  takeIfNew(requestId: string, news: News, nowMs: number): boolean
}

export function newsTracker<News extends string>(): NewsTracker<News> {
  const told = new Map<string, { news: News; at: number }>()
  return {
    forget: (requestId) => {
      told.delete(requestId)
    },
    clear: () => told.clear(),
    takeIfNew: (requestId, news, nowMs) => {
      const last = told.get(requestId)
      const justHeard =
        last && (last.news === news ? !shouldNotifyReply(last.at, nowMs) : nowMs - last.at < TOGETHER_MS)
      if (justHeard) return false
      told.set(requestId, { news, at: nowMs })
      return true
    },
  }
}

const requesterNotices = newsTracker<RequesterNews>()

function oneLine(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

export function baseUrlOf(baseUrl: string): string {
  return baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl
}

async function linksOf(request: Request, baseUrl: string): Promise<string> {
  const thread = await notifier()
    .threadLink(request.id)
    .catch(() => undefined)
  return messages().links(`${baseUrlOf(baseUrl)}/r/${request.id}`, thread)
}

export function personLabel(personId: string | undefined, mention: boolean): string | undefined {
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

export function assignmentOf(event: RequestEvent): { ownerId: string; request: Request } | undefined {
  const ownerId = newOwnerOf(event)
  const request = getRequest(event.request.id) ?? event.request
  if (!ownerId || ownerId !== request.ownerId || ownerId === event.actorId) return undefined
  if (request.stage === 'done') return undefined
  if (getBoard(request.boardId)?.settings.rules.notifyOwnerOnAssign === false) return undefined
  return { ownerId, request }
}

export async function notifyOwnerOfAssignment(event: RequestEvent, baseUrl: string): Promise<boolean> {
  const assignment = assignmentOf(event)
  if (!assignment || isRotationReason(event.activity?.data.reason)) return false
  const { ownerId, request } = assignment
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

export function newsForRequester(event: RequestEvent): RequesterNews | undefined {
  if (event.actorId === event.request.requesterId) return undefined
  if (event.name === 'request.closed') return 'closed'
  const voice = event.name === 'request.commented' ? event.activity?.voice : undefined
  return voice === 'team' || voice === 'agent' ? 'answered' : undefined
}

export async function notifyRequester(
  event: RequestEvent,
  baseUrl: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const { request, activity } = event
  if (event.name === 'request.commented' && activity?.voice === 'requester') {
    requesterNotices.forget(request.id)
    return false
  }
  const news = newsForRequester(event)
  if (!news) return false
  if (getBoard(request.boardId)?.settings.rules.notifyRequester !== true) return false
  if (!requesterNotices.takeIfNew(request.id, news, nowMs)) return false
  const url = `${baseUrlOf(baseUrl)}/r/${request.id}`
  const text =
    news === 'closed'
      ? messages().closedNotice(request.id, url, request.resolution === 'resolved')
      : messages().answerNotice(request.id, url)
  await notifier().sendDirectMessage(request.requesterId, text)
  return true
}

export function resetRequesterNotices(): void {
  requesterNotices.clear()
}

export async function announceHandoff(event: RequestEvent, baseUrl: string): Promise<boolean> {
  if (event.name !== 'request.handed_off') return false
  const request = getRequest(event.request.id) ?? event.request
  if (getBoard(request.boardId)?.settings.rules.handoffDigestAtHour !== undefined) return false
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

function pendingHandoff(request: Request): Activity | undefined {
  const activities = listActivities(request.id)
  const index = activities.findLastIndex((activity) => activity.kind === 'handoff')
  const handoff = activities[index]
  if (!handoff) return undefined
  const told = latestMark(request.id, DIGEST_MARK)
  if (told && told >= handoff.at) return undefined
  const answered = activities.slice(index + 1).some((activity) => activity.actorId === request.ownerId)
  return answered ? undefined : handoff
}

export async function runHandoffDigest(board: Board, baseUrl: string, now: Date): Promise<void> {
  const { handoffDigestAtHour, timeZone = 'UTC' } = board.settings.rules
  if (handoffDigestAtHour === undefined || !inWorkWindow(now, timeZone, handoffDigestAtHour, 24)) return
  const byOwner = new Map<string, { request: Request; handoff: Activity }[]>()
  for (const request of listRequests({ boardId: board.id, open: true, limit: 10_000 })) {
    if (!request.ownerId || request.stage === 'waiting_requester') continue
    const handoff = pendingHandoff(request)
    if (!handoff) continue
    byOwner.set(request.ownerId, [...(byOwner.get(request.ownerId) ?? []), { request, handoff }])
  }
  const text = messages()
  const today = localParts(now, timeZone).dateKey
  for (const [ownerId, entries] of byOwner) {
    const ownerKey = `owner:${ownerId}`
    const ownerMark = `${DIGEST_MARK}:${board.id}`
    const last = latestMark(ownerKey, ownerMark)
    if (last && localParts(new Date(last), timeZone).dateKey === today) continue
    addMark(ownerKey, ownerMark, now)
    const shown = entries.slice(0, MAX_DIGEST_LINES).map(({ request, handoff }) =>
      text.handoffDigestLine({
        id: request.id,
        title: escapeSlackText(oneLine(String(handoff.data.title ?? request.title), 160)),
        url: `${baseUrlOf(baseUrl)}/r/${request.id}`,
      }),
    )
    const hidden = entries.length - shown.length
    try {
      await notifier().sendDirectMessage(
        ownerId,
        [
          text.handoffDigest(entries.length),
          ...shown,
          ...(hidden > 0 ? [text.handoffDigestMore(hidden)] : []),
        ].join('\n'),
      )
      for (const { request } of entries) addMark(request.id, DIGEST_MARK, now)
    } catch (error) {
      console.error(`handoff digest failed for ${ownerId}`, error)
    }
  }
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
  if (board && isSpendingLimit(reason)) {
    await recordSpendingLimit(request, board, now)
    return false
  }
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
