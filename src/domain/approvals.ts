import { randomUUID } from 'node:crypto'
import { database, transaction } from '../db/database.js'
import { getBoard } from './boards.js'
import { emitRequestEvent } from './events.js'
import { getRequest, insertActivity, listActivities } from './requests.js'
import type { Activity, Request } from './types.js'

export type ApprovalStatus = 'pending' | 'approved' | 'declined'

export type ApprovalDecision = 'approved' | 'declined'

export type ApprovalSubject = Record<string, string | number | boolean>

export interface Approval {
  approvalId: string
  requestId: string
  status: ApprovalStatus
  title: string
  text: string
  linkUrl?: string
  linkLabel?: string
  subject?: ApprovalSubject
  requestedBy: string
  approverId: string
  requestedAt: string
  decidedBy?: string
  decidedAt?: string
}

export class ApprovalError extends Error {}

export function mayApprove(boardId: string, personId: string | undefined): boolean {
  if (!personId) return false
  const settings = getBoard(boardId)?.settings
  if (!settings) return false
  const rotation = (settings.rotation ?? []).some((member) => member.personId === personId)
  const typeOwner = (settings.types ?? []).some((type) => type.ownerId === personId)
  return rotation || typeOwner || (settings.rules?.operators ?? []).includes(personId)
}

function text(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function fromActivities(requestId: string, approvalId: string, activities: Activity[]): Approval | undefined {
  const requested = activities.find(
    (activity) => activity.kind === 'approval_requested' && activity.data.approvalId === approvalId,
  )
  if (!requested) return undefined
  const decided = activities.find(
    (activity) => activity.kind === 'approval_decided' && activity.data.approvalId === approvalId,
  )
  const decision = decided ? text(decided.data, 'decision') : undefined
  return {
    approvalId,
    requestId,
    status: decision === 'approved' || decision === 'declined' ? decision : 'pending',
    title: text(requested.data, 'title') ?? '',
    text: text(requested.data, 'text') ?? '',
    linkUrl: text(requested.data, 'linkUrl'),
    linkLabel: text(requested.data, 'linkLabel'),
    subject: requested.data.subject as ApprovalSubject | undefined,
    requestedBy: text(requested.data, 'requestedBy') ?? '',
    approverId: text(requested.data, 'approverId') ?? '',
    requestedAt: requested.at,
    decidedBy: decided?.actorId,
    decidedAt: decided?.at,
  }
}

export function findApproval(requestId: string, approvalId: string): Approval | undefined {
  return fromActivities(requestId, approvalId, listActivities(requestId))
}

export function requestApproval(input: {
  requestId: string
  title: string
  text: string
  linkUrl?: string
  linkLabel?: string
  subject?: ApprovalSubject
  requestedBy: string
}): Approval {
  const request = getRequest(input.requestId)
  if (!request) throw new ApprovalError(`request not found: ${input.requestId}`)
  if (request.stage === 'done') throw new ApprovalError(`request ${request.id} is closed`)
  if (!request.ownerId || !mayApprove(request.boardId, request.ownerId)) {
    throw new ApprovalError(
      `request ${request.id} has no owner on the board team; hand it off first so the rotation picks one`,
    )
  }
  const approvalId = randomUUID()
  const activity = insertActivity({
    requestId: request.id,
    kind: 'approval_requested',
    at: new Date().toISOString(),
    origin: 'api',
    data: {
      approvalId,
      title: input.title,
      text: input.text,
      linkUrl: input.linkUrl,
      linkLabel: input.linkLabel,
      subject: input.subject,
      requestedBy: input.requestedBy,
      approverId: request.ownerId,
    },
  })
  if (!activity) throw new ApprovalError('the approval could not be recorded')
  return findApproval(request.id, approvalId) as Approval
}

export type DecisionResult =
  | { result: 'decided'; approval: Approval; request: Request; activity: Activity }
  | { result: 'not_found' }
  | { result: 'closed'; requestId: string }
  | { result: 'already_decided'; approval: Approval }
  | { result: 'not_allowed'; approval: Approval }

export function decideApproval(input: {
  requestId: string
  approvalId: string
  actorId: string | undefined
  decision: ApprovalDecision
  now?: Date
}): DecisionResult {
  const outcome = transaction(database(), (): DecisionResult => {
    const request = getRequest(input.requestId)
    const approval = request ? findApproval(request.id, input.approvalId) : undefined
    if (!request || !approval) return { result: 'not_found' }
    if (approval.status !== 'pending') return { result: 'already_decided', approval }
    if (request.stage === 'done') return { result: 'closed', requestId: request.id }
    if (input.actorId !== approval.approverId || !mayApprove(request.boardId, input.actorId)) {
      return { result: 'not_allowed', approval }
    }
    const activity = insertActivity({
      requestId: request.id,
      kind: 'approval_decided',
      at: (input.now ?? new Date()).toISOString(),
      actorId: input.actorId,
      voice: 'team',
      origin: 'slack',
      data: {
        approvalId: approval.approvalId,
        decision: input.decision,
        title: approval.title,
        subject: approval.subject,
      },
    })
    if (!activity) return { result: 'already_decided', approval }
    return {
      result: 'decided',
      approval: findApproval(request.id, approval.approvalId) as Approval,
      request,
      activity,
    }
  })
  if (outcome.result === 'decided') {
    emitRequestEvent({
      name: 'request.approval_decided',
      request: outcome.request,
      activity: outcome.activity,
      actorId: input.actorId,
    })
  }
  return outcome
}
