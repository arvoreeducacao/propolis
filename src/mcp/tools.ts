import { replyRuleIssue } from '../agents/reply-rules.js'
import { isRestricted, managesBoard, visibilityOf } from '../domain/access.js'
import type { ApiToken } from '../domain/api-tokens.js'
import {
  type Approval,
  ApprovalError,
  type ApprovalSubject,
  findApproval,
  requestApproval,
} from '../domain/approvals.js'
import { getBoard, listBoards } from '../domain/boards.js'
import { DATE_FORMAT_HINT, isDateValue } from '../domain/dates.js'
import { listIssueTexts } from '../domain/field-rules.js'
import {
  findPersonByEmail,
  findPersonBySlackId,
  getPerson,
  personIdForSlackUser,
  slackUserIdOf,
} from '../domain/people.js'
import { linkedFields } from '../domain/record-fields.js'
import { findRecords, RecordSourceError } from '../domain/records.js'
import {
  addInternalNote,
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  findRequestBySlackThread,
  getRequest,
  insertActivity,
  listActivities,
  listRequests,
  recordHandoff,
  updateDetails,
} from '../domain/requests.js'
import type { Board, Priority, Request, Stage, WriteMethod } from '../domain/types.js'
import { sendApproval } from '../notify.js'
import { markAwaitingValidation } from '../rules/marks.js'
import { takeFromRotation } from '../rules/rotation.js'
import { slackDirectory } from '../slack/directory.js'
import { MAX_TITLE_LENGTH } from '../slack/text.js'
import type { WriteBody } from '../writes/calls.js'
import { proposeWrites, WriteProposalError } from '../writes/flow.js'

export class ToolError extends Error {}

function withoutDash(reference: string): string {
  return reference.trim().toLowerCase().replace(/-$/, '')
}

export function resolveBoard(token: ApiToken, reference: string): Board {
  const wanted = withoutDash(reference)
  const board = listBoards().find(
    (candidate) => candidate.id.toLowerCase() === wanted || withoutDash(candidate.prefix) === wanted,
  )
  if (!board) throw new ToolError(`unknown board: ${reference}`)
  assertBoardAllowed(token, board.id)
  return board
}

export function canAccessBoard(token: ApiToken, boardId: string): boolean {
  if (token.boardId) return token.boardId === boardId
  const board = getBoard(boardId)
  return !board || managesBoard(board, token.personId)
}

export function assertBoardAllowed(token: ApiToken, boardId: string): void {
  if (!canAccessBoard(token, boardId)) throw new ToolError('this token cannot access that board')
}

function assertOwnerAllowed(request: Request, personId: string): void {
  const board = getBoard(request.boardId)
  if (board && !managesBoard(board, personId)) {
    throw new ToolError(`${personId} is not a member of the restricted board ${board.id}`)
  }
}

function allowedRequest(token: ApiToken, request: Request | undefined, missing: string): Request {
  const board = request ? getBoard(request.boardId) : undefined
  if (!request || (board && isRestricted(board) && !canAccessBoard(token, board.id))) {
    throw new ToolError(missing)
  }
  assertBoardAllowed(token, request.boardId)
  return request
}

export function requireRequest(token: ApiToken, id: string): Request {
  return allowedRequest(token, getRequest(id), `request not found: ${id}`)
}

function ownerId(slackUserId: string): string {
  return personIdForSlackUser(slackUserId)
}

const SEARCH_LIMIT = 10_000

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

export async function findRecordsTool(
  token: ApiToken,
  input: { board: string; field: string; query: string },
): Promise<Record<string, unknown>> {
  const board = resolveBoard(token, input.board)
  const definition = board.settings.fields.find((field) => field.key === input.field)
  if (definition?.kind !== 'record') {
    const allowed = board.settings.fields.filter((field) => field.kind === 'record').map((field) => field.key)
    throw new ToolError(`"${input.field}" is not a record field. Allowed: ${allowed.join(', ') || 'none'}`)
  }
  try {
    const records = await findRecords(definition, input.query.trim(), board.settings.fields)
    return { count: records.length, records }
  } catch (error) {
    if (error instanceof RecordSourceError) throw new ToolError(error.message)
    throw error
  }
}

interface FoundPerson {
  slack_id?: string
  name: string
  email?: string
}

export async function findPeopleTool(input: {
  slack_ids?: string[]
  emails?: string[]
}): Promise<Record<string, unknown>> {
  const slackIds = [...new Set(input.slack_ids ?? [])]
  const emails = [...new Set((input.emails ?? []).map((email) => email.trim().toLowerCase()))]
  if (slackIds.length + emails.length === 0) throw new ToolError('send slack_ids or emails')
  const directory = slackDirectory()
  const members = directory ? await directory.members().catch(() => directory.knownMembers()) : []
  const people: FoundPerson[] = []
  const missing: string[] = []
  const isSame = (one: FoundPerson, other: FoundPerson) =>
    one.slack_id !== undefined && other.slack_id !== undefined
      ? one.slack_id === other.slack_id
      : one.email?.toLowerCase() === other.email?.toLowerCase()
  const add = (asked: string, found: FoundPerson | undefined) => {
    if (!found) missing.push(asked)
    else if (!people.some((person) => isSame(person, found))) people.push(found)
  }
  for (const slackId of slackIds) {
    const member = members.find((candidate) => candidate.slackUserId === slackId)
    const person = findPersonBySlackId(slackId)
    const name = member?.name ?? person?.name
    const email = member?.email ?? person?.email
    add(slackId, name ? { slack_id: slackId, name, ...(email ? { email } : {}) } : undefined)
  }
  for (const email of emails) {
    const member = members.find((candidate) => candidate.email?.toLowerCase() === email)
    const person = member ? undefined : findPersonByEmail(email)
    if (member) add(email, { slack_id: member.slackUserId, name: member.name, email })
    else
      add(
        email,
        person && {
          ...(person.slackUserId ? { slack_id: person.slackUserId } : {}),
          name: person.name,
          email,
        },
      )
  }
  return { people, missing }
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
    if (
      definition.kind === 'select' &&
      value !== '' &&
      !definition.options?.some((option) => option.value === value)
    ) {
      const allowed = (definition.options ?? []).map((option) => option.value).join(', ')
      throw new ToolError(`invalid value "${value}" for field "${key}". Allowed: ${allowed}`)
    }
    if (definition.kind === 'date' && value !== '' && !isDateValue(value)) {
      throw new ToolError(`invalid value "${value}" for field "${key}". Use ${DATE_FORMAT_HINT}`)
    }
    if (definition.kind === 'list' && value !== '') {
      const issues = listIssueTexts(definition, value)
      if (issues.length > 0) {
        const columns = (definition.list?.columns ?? []).map((column) => column.key).join(', ')
        throw new ToolError(`invalid list. ${issues.join('; ')}. Columns: ${columns}`)
      }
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

function assertReplyAllowed(request: Request, text: string): void {
  const issue = replyRuleIssue(getBoard(request.boardId)?.settings.agent?.replyRules, text)
  if (issue) throw new ToolError(`nothing was sent: ${issue}`)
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
  if (!input.internal && !actor) assertReplyAllowed(request, input.text)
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
  assertReplyAllowed(request, text)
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
  if (input.owner) assertOwnerAllowed(request, ownerId(input.owner))
  if (input.owner) assignOwner({ requestId: request.id, ownerId: ownerId(input.owner), origin: 'api' })
  const updated = changeStage({
    requestId: request.id,
    stage: input.stage,
    resolution: input.resolution,
    origin: 'api',
  })
  return summarize(updated)
}

export function findRequestByThreadTool(
  token: ApiToken,
  input: { channel: string; thread_ts: string },
): Record<string, unknown> {
  return summarize(
    allowedRequest(
      token,
      findRequestBySlackThread(input.channel, input.thread_ts),
      `no request for thread ${input.channel}/${input.thread_ts}`,
    ),
  )
}

export function listRequestsTool(
  token: ApiToken,
  input: { board?: string; stage?: Stage; open?: boolean; query?: string; limit?: number },
): Record<string, unknown> {
  const boardId = input.board ? resolveBoard(token, input.board).id : token.boardId
  const limit = Math.min(input.limit ?? 25, 100)
  const words = searchable(input.query ?? '')
    .split(' ')
    .filter(Boolean)
  const found = listRequests({
    boardId,
    stage: input.stage,
    open: input.open,
    visibleTo: token.boardId ? undefined : { hiddenBoardIds: visibilityOf(token.personId).hiddenBoardIds },
    limit: words.length > 0 ? SEARCH_LIMIT : limit,
  })
  if (words.length === 0) return { count: found.length, requests: found.map(summarize) }
  const recordKeys = new Map(listBoards().map((board) => [board.id, recordKeysOf(board)]))
  const matches = found.filter((request) => {
    const records = (recordKeys.get(request.boardId) ?? []).map((key) => request.fields[key])
    const text = searchable(
      [request.id, request.title, request.summary, ...records].filter(Boolean).join(' '),
    )
    return words.every((word) => text.includes(word))
  })
  return { count: matches.length, requests: matches.slice(0, limit).map(summarize) }
}

function searchable(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function recordKeysOf(board: Board): string[] {
  return board.settings.fields.flatMap((field) =>
    field.kind === 'record' ? [field.key, ...linkedFields(field)] : [],
  )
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
  const nextOwnerId = ownerId(input.owner_slack_id)
  assertOwnerAllowed(request, nextOwnerId)
  return summarize(assignOwner({ requestId: request.id, ownerId: nextOwnerId, origin: 'api' }))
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
  assertOwnerAllowed(request, person.personId)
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
  if (!request.ownerId) takeFromRotation(request.id, new Date(), 'handoff')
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

export async function proposeWritesTool(
  token: ApiToken,
  input: { id: string; label: string; calls: { method: WriteMethod; path: string; body?: WriteBody }[] },
): Promise<Record<string, unknown>> {
  const request = requireRequest(token, input.id)
  try {
    const proposal = await proposeWrites({
      requestId: request.id,
      label: input.label,
      calls: input.calls.map((call) => ({
        method: call.method,
        path: call.path,
        ...(call.body === undefined ? {} : { body: call.body }),
      })),
      proposedBy: token.name,
    })
    return {
      id: request.id,
      proposal_id: proposal.id,
      status: proposal.status,
      expires_at: proposal.expiresAt,
      requester: personSummary(proposal.requesterId),
    }
  } catch (error) {
    if (error instanceof WriteProposalError) throw new ToolError(error.message)
    throw error
  }
}
