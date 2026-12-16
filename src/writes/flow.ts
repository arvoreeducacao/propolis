import { replyRuleIssue } from '../agents/reply-rules.js'
import { getBoard } from '../domain/boards.js'
import { emitRequestEvent } from '../domain/events.js'
import { getPerson, personIdForSlackUser } from '../domain/people.js'
import { getRequest, insertActivity } from '../domain/requests.js'
import type { Activity } from '../domain/types.js'
import { refreshWriteProposal, showWriteProposal } from '../notify.js'
import { MAX_WRITE_LABEL_CHARS, type WriteCall, writeCallsIssue } from './calls.js'
import {
  claimWriteProposal,
  createWriteProposal,
  finishWriteProposal,
  getWriteProposal,
  pendingWriteProposals,
  RAN_STATUSES,
  recordWriteOutcomes,
  setWriteProposalCard,
  staleWriteProposals,
  type WriteProposal,
} from './proposals.js'
import { runWriteCalls, writesUnavailable } from './run.js'

export const RUNNING_LIMIT_MS = 30 * 60 * 1000

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export class WriteProposalError extends Error {}

export type WriteDecision = 'confirm' | 'cancel'

export type WriteClickResult =
  | 'not_found'
  | 'only_requester'
  | 'only_requester_or_operator'
  | 'not_pending'
  | 'writes_off'
  | 'no_email'
  | 'cancelled'
  | 'ran'

export interface WriteClickDeps {
  emailOf(slackUserId: string): Promise<string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
}

function callResults(proposal: WriteProposal): Record<string, unknown>[] {
  const inFlight = proposal.status === 'interrupted' ? proposal.outcomes.length : -1
  return proposal.calls.map((call, index) => {
    const outcome = proposal.outcomes[index]
    const unrun = index === inFlight ? { ran: 'unknown' } : { ran: false }
    return {
      method: call.method,
      path: call.path,
      ...(outcome ? { ok: outcome.ok, status: outcome.status, message: outcome.message } : unrun),
    }
  })
}

function hasNewerPending(proposal: WriteProposal): boolean {
  return pendingWriteProposals(proposal.requestId).some(
    (other) => other.id !== proposal.id && other.createdAt >= proposal.createdAt,
  )
}

function recordSettled(proposal: WriteProposal, at: Date): Activity | undefined {
  return insertActivity({
    requestId: proposal.requestId,
    kind: 'writes_settled',
    at: at.toISOString(),
    actorId: proposal.decidedBy,
    origin: proposal.decidedBy ? 'slack' : 'system',
    data: {
      proposalId: proposal.id,
      label: proposal.label,
      status: proposal.status,
      ...(proposal.actorEmail ? { actorEmail: proposal.actorEmail } : {}),
      calls: callResults(proposal),
    },
  })
}

async function settle(proposal: WriteProposal, at: Date): Promise<void> {
  const activity = recordSettled(proposal, at)
  await refreshWriteProposal(proposal)
  if (!activity || !RAN_STATUSES.has(proposal.status)) return
  const request = getRequest(proposal.requestId)
  if (!request) return
  emitRequestEvent({ name: 'request.writes_settled', request, activity, actorId: proposal.decidedBy })
}

export async function proposeWrites(input: {
  requestId: string
  label: string
  calls: WriteCall[]
  proposedBy: string
  now?: Date
}): Promise<WriteProposal> {
  const now = input.now ?? new Date()
  const request = getRequest(input.requestId)
  if (!request) throw new WriteProposalError(`request not found: ${input.requestId}`)
  const board = getBoard(request.boardId)
  const writes = board?.settings.writes
  const unavailable = writesUnavailable(writes)
  if (!board || !writes || unavailable)
    throw new WriteProposalError(`no writes on this board: ${unavailable}`)
  if (request.stage === 'done') throw new WriteProposalError(`request ${request.id} is closed`)
  if (!request.slack)
    throw new WriteProposalError(`request ${request.id} has no Slack thread where the requester can confirm`)
  const label = input.label.trim()
  if (!label) throw new WriteProposalError('label is empty')
  if (Array.from(label).length > MAX_WRITE_LABEL_CHARS)
    throw new WriteProposalError(`label is longer than ${MAX_WRITE_LABEL_CHARS} characters`)
  const issue =
    replyRuleIssue(board.settings.agent?.replyRules, label) ?? writeCallsIssue(writes, input.calls)
  if (issue) throw new WriteProposalError(issue)
  const proposal = createWriteProposal({
    requestId: request.id,
    label,
    calls: input.calls,
    proposedBy: input.proposedBy,
    requesterId: request.requesterId,
    now,
  })
  const card = await showWriteProposal(proposal).catch((error: unknown) => {
    console.error('could not post the write card', error instanceof Error ? error.message : error)
    return undefined
  })
  if (!card) {
    claimWriteProposal(proposal.id, 'pending', 'cancelled', { at: now })
    throw new WriteProposalError(
      'the card could not be posted in the request thread, so nothing was proposed',
    )
  }
  setWriteProposalCard(proposal.id, card)
  for (const older of pendingWriteProposals(request.id)) {
    if (older.id === proposal.id) continue
    const superseded = claimWriteProposal(older.id, 'pending', 'superseded', { at: now })
    if (superseded) await settle(superseded, now)
  }
  insertActivity({
    requestId: request.id,
    kind: 'writes_proposed',
    at: now.toISOString(),
    origin: 'agent',
    data: {
      proposalId: proposal.id,
      label,
      expiresAt: proposal.expiresAt,
      calls: input.calls.map((call) => ({ method: call.method, path: call.path })),
    },
  })
  return getWriteProposal(proposal.id) as WriteProposal
}

async function emailFor(
  personId: string,
  slackUserId: string,
  deps: WriteClickDeps,
): Promise<string | undefined> {
  const fromSlack = await deps.emailOf(slackUserId).catch(() => undefined)
  const email = (fromSlack ?? getPerson(personId)?.email)?.trim().toLowerCase()
  return email && EMAIL.test(email) ? email : undefined
}

export async function clickWrites(
  input: { proposalId: string; slackUserId: string; decision: WriteDecision },
  deps: WriteClickDeps,
): Promise<WriteClickResult> {
  const now = deps.now ?? (() => new Date())
  const proposal = getWriteProposal(input.proposalId)
  const request = proposal ? getRequest(proposal.requestId) : undefined
  if (!proposal || !request) return 'not_found'
  const personId = personIdForSlackUser(input.slackUserId)
  const board = getBoard(request.boardId)
  const isRequester = personId === proposal.requesterId
  if (input.decision === 'confirm' && !isRequester) return 'only_requester'
  const isOperator = (board?.settings.rules.operators ?? []).includes(personId)
  if (input.decision === 'cancel' && !isRequester && !isOperator) return 'only_requester_or_operator'
  if (proposal.status !== 'pending') {
    await refreshWriteProposal(proposal)
    return 'not_pending'
  }
  if (now().getTime() >= Date.parse(proposal.expiresAt)) {
    const expired = claimWriteProposal(proposal.id, 'pending', 'expired', { at: now() })
    if (expired) await settle(expired, now())
    return 'not_pending'
  }
  if (input.decision === 'cancel') {
    const cancelled = claimWriteProposal(proposal.id, 'pending', 'cancelled', {
      decidedBy: personId,
      at: now(),
    })
    if (!cancelled) return 'not_pending'
    await settle(cancelled, now())
    return 'cancelled'
  }
  const writes = board?.settings.writes
  if (!writes || writesUnavailable(writes)) return 'writes_off'
  const email = await emailFor(personId, input.slackUserId, deps)
  if (!email) return 'no_email'
  if (hasNewerPending(proposal)) return 'not_pending'
  const running = claimWriteProposal(proposal.id, 'pending', 'running', {
    decidedBy: personId,
    actorEmail: email,
    at: now(),
  })
  if (!running) return 'not_pending'
  try {
    await refreshWriteProposal(running)
    const outcomes = await runWriteCalls({
      writes,
      calls: running.calls,
      actorEmail: email,
      fetchImpl: deps.fetchImpl,
      onOutcome: (partial) => recordWriteOutcomes(running.id, partial),
    })
    const status =
      outcomes.every((outcome) => outcome.ok) && outcomes.length === running.calls.length ? 'done' : 'failed'
    const finished = finishWriteProposal(running.id, status, outcomes, now())
    if (finished) await settle(finished, now())
  } catch (error) {
    console.error('write run broke before it finished', error instanceof Error ? error.message : error)
    const recorded = getWriteProposal(running.id)?.outcomes ?? []
    const interrupted = finishWriteProposal(running.id, 'interrupted', recorded, now())
    if (interrupted) await settle(interrupted, now())
  }
  return 'ran'
}

export async function sweepWriteProposals(now: Date): Promise<number> {
  let settled = 0
  for (const stale of staleWriteProposals(now, RUNNING_LIMIT_MS)) {
    const next =
      stale.status === 'pending'
        ? claimWriteProposal(stale.id, 'pending', 'expired', { at: now })
        : finishWriteProposal(stale.id, 'interrupted', stale.outcomes, now)
    if (!next) continue
    await settle(next, now)
    settled += 1
  }
  return settled
}
