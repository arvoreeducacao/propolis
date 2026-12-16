import { randomUUID } from 'node:crypto'
import { database } from '../db/database.js'
import { WRITE_PROPOSAL_LIFETIME_MS, type WriteCall } from './calls.js'

export type WriteProposalStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'superseded'
  | 'expired'
  | 'interrupted'

export const RAN_STATUSES: ReadonlySet<WriteProposalStatus> = new Set(['done', 'failed', 'interrupted'])

export interface WriteOutcome {
  ok: boolean
  status: number
  message: string
}

export interface WriteProposal {
  id: string
  requestId: string
  status: WriteProposalStatus
  label: string
  calls: WriteCall[]
  proposedBy: string
  requesterId: string
  card?: { channel: string; ts: string }
  decidedBy?: string
  actorEmail?: string
  outcomes: WriteOutcome[]
  createdAt: string
  expiresAt: string
  decidedAt?: string
  finishedAt?: string
}

interface ProposalRow {
  id: string
  request_id: string
  status: WriteProposalStatus
  label: string
  calls: string
  proposed_by: string
  requester_id: string
  card_channel: string | null
  card_ts: string | null
  decided_by: string | null
  actor_email: string | null
  outcomes: string | null
  created_at: string
  expires_at: string
  decided_at: string | null
  finished_at: string | null
}

function toProposal(row: ProposalRow): WriteProposal {
  return {
    id: row.id,
    requestId: row.request_id,
    status: row.status,
    label: row.label,
    calls: JSON.parse(row.calls) as WriteCall[],
    proposedBy: row.proposed_by,
    requesterId: row.requester_id,
    ...(row.card_channel && row.card_ts ? { card: { channel: row.card_channel, ts: row.card_ts } } : {}),
    decidedBy: row.decided_by ?? undefined,
    actorEmail: row.actor_email ?? undefined,
    outcomes: row.outcomes ? (JSON.parse(row.outcomes) as WriteOutcome[]) : [],
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
  }
}

export function createWriteProposal(input: {
  requestId: string
  label: string
  calls: WriteCall[]
  proposedBy: string
  requesterId: string
  now?: Date
}): WriteProposal {
  const now = input.now ?? new Date()
  const id = randomUUID()
  database()
    .prepare(
      `INSERT INTO write_proposals (id, request_id, status, label, calls, proposed_by, requester_id, created_at, expires_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.requestId,
      input.label,
      JSON.stringify(input.calls),
      input.proposedBy,
      input.requesterId,
      now.toISOString(),
      new Date(now.getTime() + WRITE_PROPOSAL_LIFETIME_MS).toISOString(),
    )
  return getWriteProposal(id) as WriteProposal
}

export function getWriteProposal(id: string): WriteProposal | undefined {
  const row = database().prepare('SELECT * FROM write_proposals WHERE id = ?').get(id) as
    | ProposalRow
    | undefined
  return row ? toProposal(row) : undefined
}

export function setWriteProposalCard(id: string, card: { channel: string; ts: string }): void {
  database()
    .prepare('UPDATE write_proposals SET card_channel = ?, card_ts = ? WHERE id = ?')
    .run(card.channel, card.ts, id)
}

export function claimWriteProposal(
  id: string,
  from: WriteProposalStatus,
  to: WriteProposalStatus,
  patch: { decidedBy?: string; actorEmail?: string; at: Date },
): WriteProposal | undefined {
  const at = patch.at.toISOString()
  const decided = to === 'running' || to === 'cancelled'
  const finished = to !== 'running'
  const { changes } = database()
    .prepare(
      `UPDATE write_proposals SET status = ?, decided_by = COALESCE(?, decided_by), actor_email = COALESCE(?, actor_email),
       decided_at = COALESCE(?, decided_at), finished_at = COALESCE(?, finished_at) WHERE id = ? AND status = ?`,
    )
    .run(
      to,
      patch.decidedBy ?? null,
      patch.actorEmail ?? null,
      decided ? at : null,
      finished ? at : null,
      id,
      from,
    )
  return changes === 1 ? getWriteProposal(id) : undefined
}

export function finishWriteProposal(
  id: string,
  status: 'done' | 'failed' | 'interrupted',
  outcomes: WriteOutcome[],
  at: Date,
): WriteProposal | undefined {
  const { changes } = database()
    .prepare(
      "UPDATE write_proposals SET status = ?, outcomes = ?, finished_at = ? WHERE id = ? AND status = 'running'",
    )
    .run(status, JSON.stringify(outcomes), at.toISOString(), id)
  return changes === 1 ? getWriteProposal(id) : undefined
}

export function pendingWriteProposals(requestId: string): WriteProposal[] {
  const rows = database()
    .prepare("SELECT * FROM write_proposals WHERE request_id = ? AND status = 'pending' ORDER BY created_at")
    .all(requestId) as unknown as ProposalRow[]
  return rows.map(toProposal)
}

export function staleWriteProposals(now: Date, runningLimitMs: number): WriteProposal[] {
  const rows = database()
    .prepare(
      `SELECT * FROM write_proposals WHERE (status = 'pending' AND expires_at <= ?) OR (status = 'running' AND decided_at <= ?)
       ORDER BY created_at`,
    )
    .all(
      now.toISOString(),
      new Date(now.getTime() - runningLimitMs).toISOString(),
    ) as unknown as ProposalRow[]
  return rows.map(toProposal)
}

export function recordWriteOutcomes(id: string, outcomes: WriteOutcome[]): void {
  database()
    .prepare("UPDATE write_proposals SET outcomes = ? WHERE id = ? AND status = 'running'")
    .run(JSON.stringify(outcomes), id)
}
