import type { ApiToken } from '../domain/api-tokens.js'
import {
  type Approval,
  ApprovalError,
  type ApprovalSubject,
  findApproval,
  requestApproval,
} from '../domain/approvals.js'
import { listBoards } from '../domain/boards.js'
import {
  getKnowledgeDocument,
  listKnowledgeDocuments,
  readKnowledgePage,
  searchKnowledge,
  searchTerms,
} from '../domain/knowledge.js'
import { getPerson, personIdForSlackUser, slackUserIdOf } from '../domain/people.js'
import {
  addInternalNote,
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  getRequest,
  insertActivity,
  listActivities,
  listRequests,
  recordHandoff,
  updateDetails,
} from '../domain/requests.js'
import type { Board, Priority, Request, Stage } from '../domain/types.js'
import { sendApproval } from '../notify.js'
import { markAwaitingValidation } from '../rules/marks.js'
import { MAX_TITLE_LENGTH } from '../slack/text.js'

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

export function classifyRequestTool(
  token: ApiToken,
  input: { id: string; title?: string; type?: string; priority?: Priority; fields?: Record<string, string> },
  actor?: Actor,
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const board = listBoards().find((candidate) => candidate.id === request.boardId) as Board
  const title = input.title?.trim()
  if (input.title !== undefined && !title) throw new ToolError('title is empty')
  if (title && Array.from(title).length > MAX_TITLE_LENGTH) {
    throw new ToolError(`title is longer than ${MAX_TITLE_LENGTH} characters`)
  }
  if (!title && !input.type && !input.priority && Object.keys(input.fields ?? {}).length === 0) {
    throw new ToolError('nothing to change: send title, type, priority or fields')
  }
  validateInput(board, input)
  return summarize(
    updateDetails({
      requestId: request.id,
      title,
      type: input.type,
      priority: input.priority,
      fields: input.fields,
      actorId: actor?.personId,
      origin: 'api',
    }),
  )
}

export function getRequestTool(token: ApiToken, input: { id: string }): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  return {
    ...summarize(request),
    description: request.description,
    requester_slack_id: slackUserIdOf(request.requesterId) ?? null,
    slack: request.slack
      ? { channel: request.slack.channel, thread_ts: request.slack.threadTs, source: request.slack.source }
      : null,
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
  actor?: Actor,
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const activity = input.internal
    ? addInternalNote(request.id, input.text, actor?.personId)
    : addMessage({
        requestId: request.id,
        text: input.text,
        voice: actor ? 'team' : 'agent',
        actorId: actor?.personId,
        origin: 'api',
      })
  return { id: request.id, recorded: Boolean(activity), internal: Boolean(input.internal) }
}

export function replyToRequestTool(
  token: ApiToken,
  input: { id: string; text: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const text = input.text.trim()
  if (!text) throw new ToolError('text is empty')
  const activity = addMessage({ requestId: request.id, text, voice: 'agent', origin: 'agent' })
  return { id: request.id, replied: Boolean(activity) }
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

export interface Actor {
  personId: string
  name: string
}

function messages(request: Request) {
  const locale = process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en'
  return locale === 'pt-BR'
    ? {
        review:
          'A correção deste pedido seguiu para a revisão da engenharia. Aviso aqui quando ela estiver no ar.',
        validate: 'A correção já está no ar. Pode conferir e me dizer se ficou certo?',
        duplicate: (canonical: string, reason: string) =>
          `Este pedido é o mesmo que ${canonical}, que já está em andamento. Vamos seguir por lá. ${reason}`,
      }
    : {
        review: `The fix for ${request.id} went to engineering review. I will tell you here when it is live.`,
        validate: 'The fix is live. Can you check it and tell me if it looks right?',
        duplicate: (canonical: string, reason: string) =>
          `This request is the same as ${canonical}, which is already in progress. We will follow it there. ${reason}`,
      }
}

function requireActor(actor: Actor | undefined): Actor {
  if (!actor)
    throw new ToolError('this tool needs a person: send the actor e-mail header with a service token')
  return actor
}

function say(request: Request, text: string, actor: Actor | undefined): void {
  addMessage({
    requestId: request.id,
    text,
    voice: actor ? 'team' : 'agent',
    actorId: actor?.personId,
    origin: 'api',
  })
}

export function startWorkTool(
  token: ApiToken,
  actor: Actor | undefined,
  input: { id: string },
): Record<string, unknown> {
  const person = requireActor(actor)
  const request = requireRequest(token, input.id)
  if (request.ownerId && request.ownerId !== person.personId) {
    throw new ToolError(`request ${request.id} is owned by someone else (${request.ownerId})`)
  }
  assignOwner({ requestId: request.id, ownerId: person.personId, actorId: person.personId, origin: 'api' })
  const updated =
    request.stage === 'done'
      ? getRequest(request.id)
      : changeStage({ requestId: request.id, stage: 'doing', actorId: person.personId, origin: 'api' })
  return summarize(updated as Request)
}

export function linkPullRequestTool(
  token: ApiToken,
  actor: Actor | undefined,
  input: { id: string; url: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const match = input.url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/)
  if (!match)
    throw new ToolError('url must be a GitHub pull request, like https://github.com/owner/repo/pull/12')
  const already = listActivities(request.id).filter((activity) => activity.kind === 'pull_request')
  if (already.some((activity) => activity.data.url === input.url))
    return { id: request.id, linked: false, reason: 'already linked' }
  insertActivity({
    requestId: request.id,
    kind: 'pull_request',
    at: new Date().toISOString(),
    actorId: actor?.personId,
    origin: 'api',
    data: { url: input.url, repository: match[1], number: Number(match[2]) },
  })
  if (already.length === 0 && request.stage !== 'done') {
    if (request.stage !== 'doing') {
      changeStage({ requestId: request.id, stage: 'doing', actorId: actor?.personId, origin: 'api' })
    }
    say(request, messages(request).review, actor)
  }
  return { id: request.id, linked: true, pullRequests: already.length + 1 }
}

export function sendForValidationTool(
  token: ApiToken,
  actor: Actor | undefined,
  input: { id: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  if (request.stage === 'done') throw new ToolError(`request ${request.id} is already closed`)
  say(request, messages(request).validate, actor)
  const waiting = changeStage({
    requestId: request.id,
    stage: 'waiting_requester',
    actorId: actor?.personId,
    origin: 'api',
  })
  markAwaitingValidation(request.id, new Date())
  return summarize(waiting)
}

export function closeRequestTool(
  token: ApiToken,
  actor: Actor | undefined,
  input: { id: string; resolution?: 'resolved' | 'canceled' | 'unanswered' },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  return summarize(
    changeStage({
      requestId: request.id,
      stage: 'done',
      resolution: input.resolution ?? 'resolved',
      actorId: actor?.personId,
      origin: 'api',
    }),
  )
}

export function markDuplicateTool(
  token: ApiToken,
  actor: Actor | undefined,
  input: { id: string; canonical_id: string; reason?: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const canonical = requireRequest(token, input.canonical_id)
  if (canonical.id === request.id) throw new ToolError('a request cannot duplicate itself')
  if (canonical.stage === 'done') throw new ToolError(`${canonical.id} is closed; pick an open request`)
  const canonicalIsNewer =
    canonical.boardId === request.boardId
      ? canonical.number > request.number
      : canonical.createdAt > request.createdAt
  if (canonicalIsNewer) throw new ToolError(`${canonical.id} is newer than ${request.id}`)
  say(
    request,
    messages(request)
      .duplicate(canonical.id, input.reason ?? '')
      .trim(),
    actor,
  )
  return summarize(
    changeStage({
      requestId: request.id,
      stage: 'done',
      resolution: 'duplicate',
      actorId: actor?.personId,
      origin: 'api',
      reason: `duplicate of ${canonical.id}`,
    }),
  )
}

const MAX_SUBJECT_LENGTH = 2000

function personSummary(personId: string | undefined): { name: string; slack_id: string | null } | null {
  if (!personId) return null
  return { name: getPerson(personId)?.name ?? personId, slack_id: slackUserIdOf(personId) ?? null }
}

export async function requestApprovalTool(
  token: ApiToken,
  input: {
    id: string
    title: string
    text: string
    link_url?: string
    link_label?: string
    subject?: ApprovalSubject
  },
): Promise<Record<string, unknown>> {
  const request = requireRequest(token, input.id)
  if (input.link_url && !/^https:\/\//.test(input.link_url))
    throw new ToolError('link_url must be an https address')
  if (input.subject && JSON.stringify(input.subject).length > MAX_SUBJECT_LENGTH) {
    throw new ToolError(`subject must stay under ${MAX_SUBJECT_LENGTH} characters as JSON`)
  }
  let approval: Approval
  try {
    approval = requestApproval({
      requestId: request.id,
      title: input.title,
      text: input.text,
      linkUrl: input.link_url,
      linkLabel: input.link_label,
      subject: input.subject,
      requestedBy: token.name,
    })
  } catch (error) {
    if (error instanceof ApprovalError) throw new ToolError(error.message)
    throw error
  }
  const notified = await sendApproval(approval.approverId, approval).catch((error: unknown) => {
    console.error('could not send the approval card', error instanceof Error ? error.message : error)
    return false
  })
  return {
    id: request.id,
    approval_id: approval.approvalId,
    status: approval.status,
    approver: personSummary(approval.approverId),
    notified,
  }
}

export function getApprovalTool(
  token: ApiToken,
  input: { id: string; approval_id: string },
): Record<string, unknown> {
  const request = requireRequest(token, input.id)
  const approval = findApproval(request.id, input.approval_id)
  if (!approval) throw new ToolError(`approval not found on ${request.id}: ${input.approval_id}`)
  return {
    id: request.id,
    approval_id: approval.approvalId,
    status: approval.status,
    title: approval.title,
    subject: approval.subject ?? null,
    requested_by: approval.requestedBy,
    requested_at: approval.requestedAt,
    approver: personSummary(approval.approverId),
    decided_by: personSummary(approval.decidedBy),
    decided_at: approval.decidedAt ?? null,
  }
}

function knowledgeBoard(token: ApiToken, reference: string | undefined): Board {
  const wanted = reference ?? token.boardId
  if (!wanted) throw new ToolError('send board: this token is not tied to one board')
  return resolveBoard(token, wanted)
}

export function searchKnowledgeTool(
  token: ApiToken,
  input: { query: string; board?: string },
): Record<string, unknown> {
  const board = knowledgeBoard(token, input.board)
  if (listKnowledgeDocuments(board.id).length === 0) {
    return { found: false, reason: `the board ${board.id} has no knowledge documents` }
  }
  if (searchTerms(input.query).length === 0) {
    return { found: false, reason: 'the query has no searchable words: use the main words of the question' }
  }
  const results = searchKnowledge(board.id, input.query)
  if (results.length === 0) {
    return {
      found: false,
      reason: 'nothing in the knowledge base matches: try other words or read a document by id',
    }
  }
  return { found: true, results }
}

export function readKnowledgeDocumentTool(
  token: ApiToken,
  input: { document_id: string; part?: number },
): Record<string, unknown> {
  const document = getKnowledgeDocument(input.document_id)
  if (!document) throw new ToolError(`knowledge document not found: ${input.document_id}`)
  assertBoardAllowed(token, document.boardId)
  const page = readKnowledgePage(document, input.part ?? 1)
  if (!page) throw new ToolError(`part ${input.part} does not exist in this document`)
  const { id, ...rest } = page
  return { found: true, documentId: id, ...rest, updatedAt: document.updatedAt }
}
