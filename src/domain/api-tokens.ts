import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { database } from '../db/database.js'

export interface ApiToken {
  id: string
  name: string
  boardId?: string
  personId?: string
  createdAt: string
  revokedAt?: string
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function issueApiToken(input: { name: string; boardId?: string }): {
  token: string
  record: ApiToken
} {
  const token = `ppt_${randomBytes(24).toString('base64url')}`
  const record: ApiToken = {
    id: randomUUID(),
    name: input.name,
    boardId: input.boardId,
    createdAt: new Date().toISOString(),
  }
  database()
    .prepare('INSERT INTO api_tokens (id, name, token_hash, board_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(record.id, record.name, hash(token), record.boardId ?? null, record.createdAt)
  return { token, record }
}

export function verifyApiToken(token: string): ApiToken | undefined {
  const row = database()
    .prepare('SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .get(hash(token)) as { id: string; name: string; board_id: string | null; created_at: string } | undefined
  if (!row) return undefined
  return { id: row.id, name: row.name, boardId: row.board_id ?? undefined, createdAt: row.created_at }
}

export function listApiTokens(): ApiToken[] {
  const rows = database().prepare('SELECT * FROM api_tokens ORDER BY created_at').all() as unknown as {
    id: string
    name: string
    board_id: string | null
    created_at: string
    revoked_at: string | null
  }[]
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    boardId: row.board_id ?? undefined,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? undefined,
  }))
}

export function revokeApiToken(id: string): void {
  database().prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), id)
}
