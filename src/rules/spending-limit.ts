import { emitRequestEvent } from '../domain/events.js'
import { insertActivity, listRequests } from '../domain/requests.js'
import type { Board, Request } from '../domain/types.js'
import { notifier } from '../notify.js'
import { escapeSlackText } from '../slack/text.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { localParts } from './time.js'

const LIMIT_REASONS = ['limit_reached', 'agent_over_cap']
const LIMIT_MARK = 'agent_spending_limit'
const RESUMED_MARK = 'agent_spending_limit_resumed'
const RESUME_INSTRUCTIONS =
  'You did not answer the last message of this request because the daily spending limit was reached. Read the request again and continue from where it stopped. If nothing is missing, do nothing.'

export function isSpendingLimit(reason: string): boolean {
  return LIMIT_REASONS.some((code) => reason.includes(code))
}

function dayOf(board: Board, at: Date): string {
  return localParts(at, board.settings.rules.timeZone ?? 'UTC').dateKey
}

export async function reportSpendingLimit(request: Request, board: Board, now: Date): Promise<boolean> {
  addMark(request.id, LIMIT_MARK, now)
  const boardKey = `board:${board.id}`
  const told = latestMark(boardKey, LIMIT_MARK)
  if (told && dayOf(board, new Date(told)) === dayOf(board, now)) return false
  const personId = request.ownerId ?? board.settings.rotation[0]?.personId
  if (!personId) return false
  addMark(boardKey, LIMIT_MARK, now)
  await notifier().sendDirectMessage(
    personId,
    messages().agentLimitReached(escapeSlackText(board.settings.agent?.name ?? '')),
  )
  return true
}

export function resumeAfterSpendingLimit(board: Board, now: Date): void {
  if (!board.settings.agent?.enabled) return
  const today = dayOf(board, now)
  for (const request of listRequests({ boardId: board.id, open: true, limit: 10_000 })) {
    const stoppedAt = latestMark(request.id, LIMIT_MARK)
    if (!stoppedAt || dayOf(board, new Date(stoppedAt)) >= today) continue
    const resumedAt = latestMark(request.id, RESUMED_MARK)
    if (resumedAt && resumedAt >= stoppedAt) continue
    addMark(request.id, RESUMED_MARK, now)
    const activity = insertActivity({
      requestId: request.id,
      kind: 'internal_note',
      at: now.toISOString(),
      origin: 'system',
      data: {
        text: messages().agentLimitResumed(board.settings.agent.name),
        reminder: {
          name: 'Unanswered message',
          date: dayOf(board, new Date(stoppedAt)),
          instructions: RESUME_INSTRUCTIONS,
        },
      },
    })
    emitRequestEvent({ name: 'request.reminder_due', request, activity })
    return
  }
}
