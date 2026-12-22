import { database } from '../db/database.js'
import type { Board, BoardSettings } from './types.js'

const MAX_TITLE_LENGTH = 200

interface BoardRow {
  id: string
  name: string
  prefix: string
  description: string
  settings: string
  created_at: string
}

function toBoard(row: BoardRow): Board {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    description: row.description,
    settings: JSON.parse(row.settings) as BoardSettings,
    createdAt: row.created_at,
  }
}

export function defaultSettings(): BoardSettings {
  return {
    inputs: { slackDirectMessages: false, form: true },
    types: [
      { key: 'bug', label: 'Bug', color: '#D65A44' },
      { key: 'question', label: 'Question', color: '#5B7FD6' },
      { key: 'feedback', label: 'Feedback', color: '#8172D8' },
      { key: 'request', label: 'Request', color: '#9A9AA3' },
    ],
    fields: [],
    rotation: [],
    rules: {
      nudgeAtHour: 9,
      nudgeAfterDays: 2,
      notifyOwnerOnReply: true,
      autoCloseAfterBusinessDays: 3,
      stillNeededAfterDays: 14,
      timeZone: 'UTC',
    },
  }
}

export function createBoard(input: {
  id: string
  name: string
  prefix: string
  description?: string
  settings?: Partial<BoardSettings>
  nextNumber?: number
  now?: string
}): Board {
  const settings = { ...defaultSettings(), ...input.settings }
  const createdAt = input.now ?? new Date().toISOString()
  database()
    .prepare(
      'INSERT INTO boards (id, name, prefix, description, settings, next_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.id,
      input.name,
      input.prefix,
      input.description ?? '',
      JSON.stringify(settings),
      input.nextNumber ?? 1,
      createdAt,
    )
  return getBoardOrThrow(input.id)
}

export function getBoard(id: string): Board | undefined {
  const row = database().prepare('SELECT * FROM boards WHERE id = ?').get(id) as BoardRow | undefined
  return row ? toBoard(row) : undefined
}

export function getBoardOrThrow(id: string): Board {
  const board = getBoard(id)
  if (!board) throw new Error(`board not found: ${id}`)
  return board
}

export function fixedTitleOf(board: Board, type: string | undefined, requester?: string): string | undefined {
  const chosen = type ? board.settings.types.find((candidate) => candidate.key === type) : undefined
  if (!chosen?.fixedTitle) return undefined
  const title = chosen.fixedTitle.replaceAll('{requester}', () => requester ?? '')
  return title.replace(/[\s:,·-]+$/, '').slice(0, MAX_TITLE_LENGTH) || chosen.label
}

export function listBoards(): Board[] {
  const rows = database().prepare('SELECT * FROM boards ORDER BY created_at').all() as unknown as BoardRow[]
  return rows.map(toBoard)
}

export function findBoardBySlackChannel(channel: string): Board | undefined {
  return listBoards().find((board) => board.settings.inputs.slackChannelId === channel)
}

export function boardsWithDirectMessages(): Board[] {
  return listBoards().filter((board) => board.settings.inputs.slackDirectMessages)
}

export function directMessageChannel(board: Board): string | undefined {
  const { slackChannelId, slackDirectMessagesInChannel } = board.settings.inputs
  if (!slackChannelId || slackDirectMessagesInChannel === false) return undefined
  return slackChannelId
}

export function updateBoard(
  id: string,
  patch: { name?: string; description?: string; settings?: BoardSettings },
): Board {
  const board = getBoardOrThrow(id)
  database()
    .prepare('UPDATE boards SET name = ?, description = ?, settings = ? WHERE id = ?')
    .run(
      patch.name ?? board.name,
      patch.description ?? board.description,
      JSON.stringify(patch.settings ?? board.settings),
      id,
    )
  return getBoardOrThrow(id)
}

export function takeNextNumber(boardId: string): number {
  const row = database()
    .prepare('UPDATE boards SET next_number = next_number + 1 WHERE id = ? RETURNING next_number')
    .get(boardId) as { next_number: number } | undefined
  if (!row) throw new Error(`board not found: ${boardId}`)
  return row.next_number - 1
}

export function ensureNextNumberAbove(boardId: string, number: number): void {
  database()
    .prepare('UPDATE boards SET next_number = ? WHERE id = ? AND next_number < ?')
    .run(number + 1, boardId, number + 1)
}

export function postsSlackNotices(boardId: string): boolean {
  return getBoard(boardId)?.settings.rules?.slackNotices !== false
}
