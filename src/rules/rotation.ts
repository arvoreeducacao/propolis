import { getBoard } from '../domain/boards.js'
import { assignOwner, changeStage, getRequest } from '../domain/requests.js'
import type { Board, RequestEvent } from '../domain/types.js'
import { pickNextMember } from './decisions.js'
import { awayUntilOf, mentionGroupForAwayOwner } from './group-mention.js'
import { addMark, latestMarkRule } from './marks.js'

const ROTATION_PREFIX = 'rotation:'

const ROTATION_REASONS = ['handoff', 'agent_failure'] as const

export type RotationReason = (typeof ROTATION_REASONS)[number]

export function isRotationReason(value: unknown): value is RotationReason {
  return ROTATION_REASONS.includes(value as RotationReason)
}

function agentHandlesRequests(board: Board | undefined): boolean {
  return board?.settings.agent?.enabled === true
}

export function takeFromRotation(
  requestId: string,
  now: Date = new Date(),
  reason?: RotationReason,
): string | undefined {
  const request = getRequest(requestId)
  if (!request || request.ownerId || request.stage === 'done') return undefined
  const board = getBoard(request.boardId)
  const typeOwner = board?.settings.types.find((type) => type.key === request.type)?.ownerId
  if (board && typeOwner) {
    const awayUntil = awayUntilOf(board, typeOwner, now)
    if (!awayUntil) {
      assignOwner({ requestId: request.id, ownerId: typeOwner, origin: 'system', reason })
      return typeOwner
    }
    if (board.settings.rules.escalation) {
      mentionGroupForAwayOwner(request.id, board, typeOwner, awayUntil, now).catch((error: unknown) =>
        console.error(`could not mention the group on ${request.id}`, error),
      )
      return undefined
    }
  }
  const rotation = board?.settings.rotation ?? []
  if (rotation.length === 0) return undefined
  const stateKey = `board:${request.boardId}`
  const lastRule = latestMarkRule(stateKey, ROTATION_PREFIX)
  const lastPersonId = lastRule?.slice(ROTATION_PREFIX.length)
  const next = pickNextMember(rotation, lastPersonId, now)
  if (!next) return undefined
  addMark(stateKey, `${ROTATION_PREFIX}${next}`, now)
  assignOwner({ requestId: request.id, ownerId: next, origin: 'system', reason })
  return next
}

export function assignFromRotation(event: RequestEvent, now: Date = new Date()): string | undefined {
  const board = getBoard(event.request.boardId)
  if (agentHandlesRequests(board)) {
    return event.name === 'request.handed_off'
      ? takeFromRotation(event.request.id, now, 'handoff')
      : undefined
  }
  return event.name === 'request.created' ? takeFromRotation(event.request.id, now) : undefined
}

export type NudgeActionResult = 'resolved' | 'passed' | 'not_allowed' | 'closed' | 'nobody'

function mayAct(boardId: string, ownerId: string | undefined, actorId: string): boolean {
  const operators = getBoard(boardId)?.settings.rules.operators ?? []
  return actorId === ownerId || operators.includes(actorId)
}

export function resolveFromNudge(requestId: string, actorId: string): NudgeActionResult {
  const request = getRequest(requestId)
  if (!request || request.stage === 'done') return 'closed'
  if (!mayAct(request.boardId, request.ownerId, actorId)) return 'not_allowed'
  changeStage({ requestId, stage: 'done', resolution: 'resolved', actorId, origin: 'slack' })
  return 'resolved'
}

export function passFromNudge(
  requestId: string,
  actorId: string,
  now: Date = new Date(),
): { result: NudgeActionResult; ownerId?: string } {
  const request = getRequest(requestId)
  if (!request || request.stage === 'done') return { result: 'closed' }
  if (!mayAct(request.boardId, request.ownerId, actorId)) return { result: 'not_allowed' }
  const rotation = getBoard(request.boardId)?.settings.rotation ?? []
  const start = rotation.findIndex((member) => member.personId === (request.ownerId ?? actorId))
  const ordered = [...rotation.slice(start + 1), ...rotation.slice(0, start + 1)].filter(
    (member) => member.personId !== request.ownerId,
  )
  const next = pickNextMember(ordered, ordered.at(-1)?.personId, now)
  if (!next) return { result: 'nobody' }
  assignOwner({ requestId, ownerId: next, actorId, origin: 'slack' })
  return { result: 'passed', ownerId: next }
}
