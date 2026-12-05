import type { Board, Request, Stage } from '../domain/types.js'
import type { ApiToken } from '../domain/api-tokens.js'
import { listBoards } from '../domain/boards.js'
import { personIdForSlackUser } from '../domain/people.js'
import {
  addInternalNote,
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getRequest,
  listActivities,
  listRequests,
  recordHandoff,
} from '../domain/requests.js'

export class ToolError extends Error {}

export function resolveBoard(token: ApiToken, reference: string): Board {
  const wanted = reference.toLowerCase()
  const board = listBoards().find(
    (candidate) => candidate.id.toLowerCase() === wanted || candidate.prefix.toLowerCase() === wanted,
  )
  if (!board) throw new ToolError(`unknown board: ${reference}`)
  assertBoardAllowed(token, board.id)
  return board
}

export function assertBoardAllowed(token: ApiToken, boardId: string): void {
  if (token.boardId && token.boardId !== boardId) throw new ToolError('this token cannot access that board')
}

export function requireRequest(token: ApiToken, id: string): Request {
  const request = getRequest(id)
  if (!request) throw new ToolError(`request not found: ${id}`)
  assertBoardAllowed(token, request.boardId)
  return request
}

function ownerId(slackUserId: string): string {
  return personIdForSlackUser(slackUserId)
}

function summarize(request: Request): Record<string, unknown> {
  return {
    id: request.id,
    board: request.boardId,
    title: request.title,
    stage: request.stage,
    resolution: request.resolution,
    type: request.type,
    priority: request.priority,
    owner: request.ownerId,
    requester: request.requesterId,
    fields: request.fields,
    stageSince: request.stageSince,
    updatedAt: request.updatedAt,
  }
}

function validateInput(board: Board, input: { type?: string; fields?: Record<string, string> }): void {
  if (input.type && !board.settings.types.some((type) => type.key === input.type)) {
    const allowed = board.settings.types.map((type) => type.key).join(', ')
    throw new ToolError(`unknown type "${input.type}" for board ${board.id}. Allowed: ${allowed}`)
  }
  for (const [key, value] of Object.entries(input.fields ?? {})) {
    const definition = board.settings.fields.find((field) => field.key === key)
    if (!definition) {
      const allowed = board.settings.fields.map((field) => field.key).join(', ') || 'none'
      throw new ToolError(`unknown field "${key}" for board ${board.id}. Allowed: ${allowed}`)
    }
    if (definition.kind === 'select' && !definition.options?.some((option) => option.value === value)) {
      const allowed = (definition.options ?? []).map((option) => option.value).join(', ')
      throw new ToolError(`invalid value "${value}" for field "${key}". Allowed: ${allowed}`)
    }
  }
}

export function createRequestTool(
  token: ApiToken,
  input: {
    board: string
    title: string
    description?: string
    type?: string
    fields?: Record<string, string>
    requester_slack_id?: string
  },
): Record<string, unknown> {
  const board = resolveBoard(token, input.board)
  validateInput(board, input)
  const created = createRequest({
    boardId: board.id,
    title: input.title,
    description: input.description,
    type: input.type,
    fields: input.fields,
    requesterId: input.requester_slack_id ? ownerId(input.requester_slack_id) : `api:${token.name}`,
    origin: 'api',
  })
  return summarize(created)
}

export function getRequestTool(token: ApiToken, input: { id: string }): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  return {
    ...summarize(request),
    description: request.description,
    activities: listActivities(request.id).map((activity) => ({
      kind: activity.kind,
      at: activity.at,
      voice: activity.voice,
      origin: activity.origin,
      data: activity.data,
    })),
  }
}

export function commentRequestTool(
  token: ApiToken,
  input: { id: string; text: string; internal?: boolean },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const activity = input.internal
    ? addInternalNote(request.id, input.text)
    : addMessage({ requestId: request.id, text: input.text, voice: 'agent', origin: 'api' })
  return { id: request.id, recorded: Boolean(activity), internal: Boolean(input.internal) }
}

export function updateStatusTool(
  token: ApiToken,
  input: {
    id: string
    stage: Stage
    resolution?: 'resolved' | 'canceled' | 'duplicate' | 'unanswered'
    owner?: string
  },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  if (input.resolution && input.stage !== 'done') throw new ToolError('resolution only applies to stage done')
  if (input.owner) assignOwner({ requestId: request.id, ownerId: ownerId(input.owner), origin: 'api' })
  const updated = changeStage({
    requestId: request.id,
    stage: input.stage,
    resolution: input.resolution,
    origin: 'api',
  })
  return summarize(updated)
}

export function listRequestsTool(
  token: ApiToken,
  input: { board?: string; stage?: Stage; open?: boolean; limit?: number },
): Record<string, unknown> {
  const boardId = input.board ? resolveBoard(token, input.board).id : token.boardId
  const requests = listRequests({
    boardId,
    stage: input.stage,
    open: input.open,
    limit: Math.min(input.limit ?? 25, 100),
  })
  return { count: requests.length, requests: requests.map(summarize) }
}

export function handoffRequestTool(
  token: ApiToken,
  input: { id: string; title: string; diagnosis: string; prompt?: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const activity = recordHandoff({
    requestId: request.id,
    title: input.title,
    diagnosis: input.diagnosis,
    prompt: input.prompt,
    origin: 'api',
  })
  return { id: request.id, recorded: Boolean(activity) }
}

export function assignRequestTool(
  token: ApiToken,
  input: { id: string; owner_slack_id: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  return summarize(
    assignOwner({ requestId: request.id, ownerId: ownerId(input.owner_slack_id), origin: 'api' }),
  )
}
