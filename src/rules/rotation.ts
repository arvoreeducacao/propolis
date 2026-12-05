import { getBoard } from '../domain/boards.js'
import { assignOwner, getRequest } from '../domain/requests.js'
import type { RequestEvent } from '../domain/types.js'
import { pickNextMember } from './decisions.js'
import { addMark, latestMarkRule } from './marks.js'

const ROTATION_PREFIX = 'rotation:'

export function assignFromRotation(event: RequestEvent, now: Date = new Date()): string | undefined {
  if (event.name !== 'request.created') return undefined
  const request = getRequest(event.request.id)
  if (!request || request.ownerId) return undefined
  const board = getBoard(request.boardId)
  const rotation = board?.settings.rotation ?? []
  if (rotation.length === 0) return undefined
  const stateKey = `board:${request.boardId}`
  const lastRule = latestMarkRule(stateKey, ROTATION_PREFIX)
  const lastPersonId = lastRule?.slice(ROTATION_PREFIX.length)
  const next = pickNextMember(rotation, lastPersonId, now)
  if (!next) return undefined
  addMark(stateKey, `${ROTATION_PREFIX}${next}`, now)
  assignOwner({ requestId: request.id, ownerId: next, origin: 'system' })
  return next
}
