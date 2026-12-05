import type { Config } from '../config.js'
import { listBoards } from '../domain/boards.js'
import { onRequestEvent } from '../domain/events.js'
import { addInternalNote, changeStage, listRequests } from '../domain/requests.js'
import type { Board, Request, RequestEvent } from '../domain/types.js'
import { notifier } from '../notify.js'
import {
  autoCloseDecision,
  inWorkWindow,
  needsStillNeededQuestion,
  shouldNotifyReply,
  stalledByOwner,
} from './decisions.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { assignFromRotation } from './rotation.js'
import { localParts } from './time.js'

const TICK_MS = 60_000
const replyNotifiedAt = new Map<string, number>()

function timeZoneOf(board: Board): string {
  return board.settings.rules.timeZone ?? 'UTC'
}

async function postNotice(request: Request, text: string): Promise<void> {
  await notifier().postToRequestThread(request.id, text)
  addInternalNote(request.id, messages().noticeRecord(text))
}

async function runNudges(board: Board, now: Date): Promise<void> {
  const { nudgeAtHour, nudgeAfterDays } = board.settings.rules
  if (nudgeAtHour === undefined || !nudgeAfterDays) return
  if (!inWorkWindow(now, timeZoneOf(board), nudgeAtHour)) return
  const today = localParts(now, timeZoneOf(board)).dateKey
  const text = messages()
  const grouped = stalledByOwner(listRequests({ boardId: board.id, open: true }), now, nudgeAfterDays)
  for (const [ownerId, entries] of grouped) {
    const markKey = `owner:${ownerId}`
    const rule = `nudge:${board.id}`
    const last = latestMark(markKey, rule)
    if (last && localParts(new Date(last), timeZoneOf(board)).dateKey === today) continue
    addMark(markKey, rule, now)
    const lines = entries.map(({ request, idleDays }) =>
      text.nudgeLine(request.id, request.title, request.stage, idleDays),
    )
    await notifier().sendDirectMessage(ownerId, text.nudge(entries.length, nudgeAfterDays, lines))
  }
}

async function runAutoClose(board: Board, now: Date): Promise<void> {
  const days = board.settings.rules.autoCloseAfterBusinessDays
  if (!days) return
  const text = messages()
  const waiting = listRequests({ boardId: board.id, stage: 'waiting_requester' })
  for (const request of waiting) {
    const decision = autoCloseDecision({
      request,
      now,
      timeZone: timeZoneOf(board),
      afterBusinessDays: days,
      warnedAt: latestMark(request.id, 'auto_close_warning'),
    })
    if (decision === 'warn') {
      addMark(request.id, 'auto_close_warning', now)
      await postNotice(request, text.autoCloseWarning())
    } else if (decision === 'close') {
      await postNotice(request, text.autoCloseNote(days))
      changeStage({
        requestId: request.id,
        stage: 'done',
        resolution: 'unanswered',
        origin: 'system',
        reason: text.autoCloseReason(days),
      })
    }
  }
}

async function runStillNeeded(board: Board, now: Date): Promise<void> {
  const days = board.settings.rules.stillNeededAfterDays
  if (!days) return
  for (const request of listRequests({ boardId: board.id, open: true })) {
    const needed = needsStillNeededQuestion({
      request,
      now,
      afterDays: days,
      alreadyAsked: latestMark(request.id, 'still_needed') !== undefined,
    })
    if (!needed) continue
    addMark(request.id, 'still_needed', now)
    await postNotice(request, messages().stillNeeded())
  }
}

export async function runRulesTick(now: Date = new Date()): Promise<void> {
  for (const board of listBoards()) {
    const timeZone = timeZoneOf(board)
    const hour = board.settings.rules.nudgeAtHour ?? 9
    if (!inWorkWindow(now, timeZone, hour)) continue
    for (const run of [runNudges, runAutoClose, runStillNeeded]) {
      try {
        await run(board, now)
      } catch (error) {
        console.error(`rule failed on board ${board.id}`, error)
      }
    }
  }
}

export async function notifyOwnerOfReply(event: RequestEvent, nowMs: number = Date.now()): Promise<boolean> {
  if (event.name !== 'request.commented' || event.activity?.voice !== 'requester') return false
  const board = listBoards().find((candidate) => candidate.id === event.request.boardId)
  if (!board?.settings.rules.notifyOwnerOnReply) return false
  const ownerId = event.request.ownerId
  if (!ownerId || ownerId === event.request.requesterId) return false
  if (!shouldNotifyReply(replyNotifiedAt.get(event.request.id), nowMs)) return false
  replyNotifiedAt.set(event.request.id, nowMs)
  const raw = String(event.activity?.data.text ?? '')
  const snippet = raw.length > 300 ? `${raw.slice(0, 300)}...` : raw
  await notifier().sendDirectMessage(
    ownerId,
    messages().replyNotice(event.request.id, event.request.title, snippet),
  )
  return true
}

export function resetReplyDebounce(): void {
  replyNotifiedAt.clear()
}

export function startRules(_config: Config): () => void {
  const stopEvents = onRequestEvent(async (event) => {
    assignFromRotation(event)
    await notifyOwnerOfReply(event)
  })
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    runRulesTick()
      .catch((error: unknown) => console.error('rules tick failed', error))
      .finally(() => {
        running = false
      })
  }, TICK_MS)
  timer.unref()
  return () => {
    clearInterval(timer)
    stopEvents()
  }
}
