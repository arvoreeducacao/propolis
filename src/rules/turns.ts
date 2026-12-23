import { database } from '../db/database.js'
import { requestFor, visibilityOf } from '../domain/access.js'
import { getBoard } from '../domain/boards.js'
import { listRequests } from '../domain/requests.js'
import type { Request } from '../domain/types.js'
import { autoCloseDay, workWindowOf } from './decisions.js'
import { latestMark } from './marks.js'

export const AGENT_RUN_TTL_MS = 30 * 60_000

export type TurnGroup = 'yours' | 'waiting' | 'agent' | 'asked'
export type TurnReason = 'approval' | 'replied' | 'handoff' | 'your_reply'

export interface TurnSignals {
  pendingApprovers: string[]
  agentWorkingSince?: string
  handedOffTo?: string
}

export interface Turn {
  group: TurnGroup
  reason?: TurnReason
}

export interface TurnItem extends Turn {
  request: Request
  closesOn?: string
  agentSince?: string
}

export type MineTurns = Record<TurnGroup, TurnItem[]>

function requesterReplied(request: Request): boolean {
  return (
    request.stage === 'waiting_requester' &&
    request.lastVoice === 'requester' &&
    Boolean(request.lastVoiceAt && request.lastVoiceAt > request.stageSince)
  )
}

export function waitsOnRequester(request: Request): boolean {
  return (
    request.stage === 'waiting_requester' && (request.lastVoice === 'team' || request.lastVoice === 'agent')
  )
}

export function turnOf(request: Request, personId: string, signals: TurnSignals): Turn | undefined {
  if (request.stage === 'done') return undefined
  if (request.ownerId === personId) {
    if (signals.pendingApprovers.includes(personId)) return { group: 'yours', reason: 'approval' }
    if (signals.agentWorkingSince) return { group: 'agent' }
    if (requesterReplied(request)) return { group: 'yours', reason: 'replied' }
    if (request.stage === 'waiting_requester') return { group: 'waiting' }
    return signals.handedOffTo === personId ? { group: 'yours', reason: 'handoff' } : { group: 'yours' }
  }
  if (request.requesterId !== personId) return undefined
  return waitsOnRequester(request) ? { group: 'asked', reason: 'your_reply' } : { group: 'asked' }
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function activityRows(
  kinds: string[],
  requestIds: string[],
): { request_id: string; kind: string; at: string; origin: string | null; data: string }[] {
  if (requestIds.length === 0) return []
  return database()
    .prepare(
      `SELECT request_id, kind, at, origin, data FROM activities WHERE kind IN (${placeholders(kinds.length)}) AND request_id IN (${placeholders(requestIds.length)}) ORDER BY id`,
    )
    .all(...kinds, ...requestIds) as unknown as {
    request_id: string
    kind: string
    at: string
    origin: string | null
    data: string
  }[]
}

function answeredByTheTeamSince(request: Request | undefined, at: string): boolean {
  return (
    request?.stage === 'waiting_requester' &&
    request.lastVoice === 'team' &&
    Boolean(request.lastVoiceAt && request.lastVoiceAt > at)
  )
}

function pendingApprovers(requests: Request[]): Map<string, string[]> {
  const byId = new Map(requests.map((request) => [request.id, request]))
  const requested = new Map<string, { requestId: string; approverId: string; at: string }>()
  for (const row of activityRows(['approval_requested', 'approval_decided'], [...byId.keys()])) {
    const data = JSON.parse(row.data) as { approvalId?: string; approverId?: string }
    if (!data.approvalId) continue
    if (row.kind === 'approval_requested' && data.approverId) {
      requested.set(data.approvalId, { requestId: row.request_id, approverId: data.approverId, at: row.at })
    } else {
      requested.delete(data.approvalId)
    }
  }
  const result = new Map<string, string[]>()
  for (const { requestId, approverId, at } of requested.values()) {
    if (answeredByTheTeamSince(byId.get(requestId), at)) continue
    result.set(requestId, [...(result.get(requestId) ?? []), approverId])
  }
  return result
}

function handedOffTo(requestIds: string[]): Map<string, string> {
  const result = new Map<string, string>()
  for (const row of activityRows(['owner_changed'], requestIds)) {
    const data = JSON.parse(row.data) as { to?: string; reason?: string }
    if ((data.reason === 'handoff' || data.reason === 'agent_failure') && data.to) {
      result.set(row.request_id, data.to)
    } else {
      result.delete(row.request_id)
    }
  }
  return result
}

function agentWorkingSince(requestIds: string[], now: Date): Map<string, string> {
  const result = new Map<string, string>()
  if (requestIds.length === 0) return result
  const cutoff = new Date(now.getTime() - AGENT_RUN_TTL_MS).toISOString()
  const deliveries = database()
    .prepare(
      `SELECT request_id, status, created_at FROM deliveries WHERE request_id IN (${placeholders(requestIds.length)}) AND created_at >= ? ORDER BY created_at`,
    )
    .all(...requestIds, cutoff) as unknown as { request_id: string; status: string; created_at: string }[]
  for (const delivery of deliveries) {
    if (delivery.status === 'pending' || delivery.status === 'delivered') {
      result.set(delivery.request_id, delivery.created_at)
    } else {
      result.delete(delivery.request_id)
    }
  }
  if (result.size === 0) return result
  const working = [...result.keys()]
  const agentActivities = database()
    .prepare(
      `SELECT request_id, at FROM activities WHERE origin = 'agent' AND at >= ? AND request_id IN (${placeholders(working.length)})`,
    )
    .all(cutoff, ...working) as unknown as { request_id: string; at: string }[]
  for (const activity of agentActivities) {
    const since = result.get(activity.request_id)
    if (since && activity.at >= since) result.delete(activity.request_id)
  }
  return result
}

function closesOn(request: Request, now: Date): string | undefined {
  const rules = getBoard(request.boardId)?.settings.rules
  if (!rules?.autoCloseAfterBusinessDays) return undefined
  return autoCloseDay({
    request,
    now,
    timeZone: rules.timeZone ?? 'UTC',
    afterBusinessDays: rules.autoCloseAfterBusinessDays,
    window: workWindowOf(rules),
    warnedAt: latestMark(request.id, 'auto_close_warning'),
  })
}

export function mineTurns(personId: string, now: Date = new Date()): MineTurns {
  const visibleTo = visibilityOf(personId)
  const owned = listRequests({ ownerId: personId, open: true, visibleTo, limit: 10_000 })
  const asked = listRequests({ requesterId: personId, open: true, limit: 10_000 }).filter(
    (request) => request.ownerId !== personId,
  )
  const requests = [...owned, ...asked]
  const ownedIds = owned.map((request) => request.id)
  const approvals = pendingApprovers(requests)
  const handoffs = handedOffTo(ownedIds)
  const agentRuns = agentWorkingSince(ownedIds, now)
  const turns: MineTurns = { yours: [], waiting: [], agent: [], asked: [] }
  for (const request of requests) {
    const agentSince = agentRuns.get(request.id)
    const turn = turnOf(request, personId, {
      pendingApprovers: approvals.get(request.id) ?? [],
      agentWorkingSince: agentSince,
      handedOffTo: handoffs.get(request.id),
    })
    if (!turn) continue
    const item: TurnItem = { ...turn, request: requestFor(request, personId) }
    if (turn.group === 'waiting' || turn.reason === 'your_reply') item.closesOn = closesOn(request, now)
    if (turn.group === 'agent') item.agentSince = agentSince
    turns[turn.group].push(item)
  }
  return turns
}

export function myTurnCount(turns: MineTurns): number {
  return turns.yours.length + turns.asked.filter((item) => item.reason === 'your_reply').length
}
