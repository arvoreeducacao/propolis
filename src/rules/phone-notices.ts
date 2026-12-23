import { getBoard } from '../domain/boards.js'
import { getPerson } from '../domain/people.js'
import { getRequest } from '../domain/requests.js'
import type { Request, RequestEvent } from '../domain/types.js'
import type { SendPhoneNotice } from '../phone.js'
import { inWorkWindow } from './decisions.js'
import { messages, type PhoneNews } from './i18n.js'
import { addMark, listMarks, removeMark } from './marks.js'
import { assignmentOf, baseUrlOf, newsForRequester, newsTracker } from './notices.js'
import { waitsOnRequester } from './turns.js'

const PHONE_HOURS = { start: 8, end: 19 }
const HELD_KEY = 'phone_held'

interface News {
  kind: PhoneNews
  personId: string
  request: Request
}

interface HeldNews extends News {
  markId: number
}

export interface PhoneNotices {
  onEvent(event: RequestEvent, now?: Date): void
  releaseHeld(now?: Date): void
}

function newsOf(event: RequestEvent): News | undefined {
  const assignment = assignmentOf(event)
  if (assignment) return { kind: 'assigned', personId: assignment.ownerId, request: assignment.request }
  const { request } = event
  const startsWaiting =
    event.name === 'request.status_changed' &&
    waitsOnRequester(request) &&
    event.actorId !== request.requesterId
  const kind = startsWaiting ? 'waiting' : newsForRequester(event)
  return kind && { kind, personId: request.requesterId, request }
}

function phoneRings(request: Request, now: Date): boolean {
  const rules = getBoard(request.boardId)?.settings.rules
  const { start, end } = rules?.workHours ?? PHONE_HOURS
  return inWorkWindow(now, rules?.timeZone ?? 'UTC', start, end)
}

function requesterNewsNow(request: Request): PhoneNews {
  if (request.stage === 'done') return 'closed'
  return waitsOnRequester(request) ? 'waiting' : 'answered'
}

function heldNews(rule: string, at: string): News | undefined {
  const [kind, requestId = '', ...person] = rule.split('|')
  const personId = person.join('|')
  const request = getRequest(requestId)
  if (!request) return undefined
  if (kind === 'assigned') {
    const stillTheirs = request.ownerId === personId && request.stage !== 'done'
    return stillTheirs ? { kind, personId, request } : undefined
  }
  const repliedSince = request.lastVoice === 'requester' && (request.lastVoiceAt ?? '') > at
  return repliedSince ? undefined : { kind: requesterNewsNow(request), personId, request }
}

export function phoneNotices(baseUrl: string, send: SendPhoneNotice): PhoneNotices {
  const toldRequester = newsTracker<PhoneNews>()
  const base = baseUrlOf(baseUrl)

  function tell({ kind, personId, request }: News, event: string): void {
    const email = getPerson(personId)?.email
    if (!email) return
    send({
      id: `${request.id}-${kind}-${event}`,
      to: [email],
      ...messages().phoneNotice(kind, request.id),
      url: `${base}/r/${request.id}`,
    })
  }

  function tellTogether(personId: string, held: HeldNews[]): void {
    const requests = new Set(held.map(({ request }) => request.id))
    const last = held.at(-1)
    if (!last) return
    if (requests.size === 1) {
      tell(last, `held-${last.markId}`)
      return
    }
    const email = getPerson(personId)?.email
    if (!email) return
    send({
      id: `held-${last.markId}`,
      to: [email],
      ...messages().phoneSummary(requests.size),
      url: `${base}/mine`,
    })
  }

  return {
    onEvent(event, now = new Date()) {
      if (event.name === 'request.commented' && event.activity?.voice === 'requester') {
        toldRequester.forget(event.request.id)
        return
      }
      const news = newsOf(event)
      if (!news) return
      if (!phoneRings(news.request, now)) {
        addMark(HELD_KEY, `${news.kind}|${news.request.id}|${news.personId}`, now)
        return
      }
      if (news.kind !== 'assigned' && !toldRequester.takeIfNew(news.request.id, news.kind, now.getTime()))
        return
      tell(news, String(event.activity?.id ?? 'created'))
    },
    releaseHeld(now = new Date()) {
      const byPerson = new Map<string, HeldNews[]>()
      for (const mark of listMarks(HELD_KEY)) {
        const news = heldNews(mark.rule, mark.at)
        if (news && !phoneRings(news.request, now)) continue
        removeMark(mark.id)
        if (!news) continue
        byPerson.set(news.personId, [...(byPerson.get(news.personId) ?? []), { ...news, markId: mark.id }])
      }
      for (const [personId, held] of byPerson) tellTogether(personId, held)
    },
  }
}
