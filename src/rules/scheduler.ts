import type { Config } from '../config.js'
import { isRestricted } from '../domain/access.js'
import { listBoards, postsSlackNotices } from '../domain/boards.js'
import { onRequestEvent } from '../domain/events.js'
import { addInternalNote, changeStage, listRequests } from '../domain/requests.js'
import { stageLabelOf } from '../domain/stages.js'
import type { Board, Request, RequestEvent } from '../domain/types.js'
import { type NudgeItem, notifier, sendNudge } from '../notify.js'
import { phoneSender } from '../phone.js'
import { escapeSlackText, slackMrkdwn } from '../slack/text.js'
import { sweepWriteProposals } from '../writes/flow.js'
import {
  autoCloseDecision,
  inWorkWindow,
  needsStillNeededQuestion,
  nudgeHourReached,
  shouldNotifyReply,
  stalledByOwner,
  stalledForOperators,
  workWindowOf,
} from './decisions.js'
import { runGroupMentions } from './group-mention.js'
import { messages } from './i18n.js'
import { addMark, awaitsValidation, latestMark } from './marks.js'
import {
  announceHandoff,
  baseUrlOf,
  notifyOwnerOfAssignment,
  notifyRequester,
  personLabel,
  runHandoffDigest,
} from './notices.js'
import { phoneNotices } from './phone-notices.js'
import { runReminders } from './reminders.js'
import { assignFromRotation } from './rotation.js'
import { resumeAfterSpendingLimit } from './spending-limit.js'
import { localParts } from './time.js'

const TICK_MS = 60_000
const replyNotifiedAt = new Map<string, number>()

function timeZoneOf(board: Board): string {
  return board.settings.rules.timeZone ?? 'UTC'
}

async function postNotice(request: Request, text: string, always = false): Promise<void> {
  if (always || postsSlackNotices(request.boardId)) await notifier().postToRequestThread(request.id, text)
  addInternalNote(request.id, messages().noticeRecord(text))
}

const MAX_NUDGE_ITEMS = 15

function onceToday(markKey: string, rule: string, now: Date, timeZone: string): boolean {
  const last = latestMark(markKey, rule)
  const today = localParts(now, timeZone).dateKey
  if (last && localParts(new Date(last), timeZone).dateKey === today) return false
  addMark(markKey, rule, now)
  return true
}

function nudgeItems(board: Board, entries: { request: Request; idleDays: number }[]): NudgeItem[] {
  const text = messages()
  return entries.slice(0, MAX_NUDGE_ITEMS).map(({ request, idleDays }) => ({
    requestId: request.id,
    line: text.nudgeLine(
      request.id,
      escapeSlackText(request.title),
      stageLabelOf(board.settings, request.stage) ?? request.stage,
      idleDays,
    ),
    canPass: board.settings.rotation.length > 1,
  }))
}

async function runNudges(board: Board, now: Date): Promise<void> {
  const { nudgeAtHour, nudgeAfterDays, escalateAfterDays, operators } = board.settings.rules
  if (nudgeAtHour === undefined || !nudgeAfterDays) return
  const timeZone = timeZoneOf(board)
  if (!nudgeHourReached(now, timeZone, nudgeAtHour, workWindowOf(board.settings.rules).end)) return
  const text = messages()
  const grouped = stalledByOwner(listRequests({ boardId: board.id, open: true }), now, nudgeAfterDays)
  for (const [ownerId, entries] of grouped) {
    if (!onceToday(`owner:${ownerId}`, `nudge:${board.id}`, now, timeZone)) continue
    await sendNudge(ownerId, text.nudge(entries.length, nudgeAfterDays), nudgeItems(board, entries))
  }
  if (!escalateAfterDays || !operators?.length) return
  const late = stalledForOperators(grouped, escalateAfterDays)
  if (late.length === 0) return
  for (const operatorId of operators) {
    if (!onceToday(`operator:${operatorId}`, `escalate:${board.id}`, now, timeZone)) continue
    await sendNudge(operatorId, text.escalation(late.length, escalateAfterDays), nudgeItems(board, late))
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
    const validated = awaitsValidation(request)
    if (decision === 'warn') {
      addMark(request.id, 'auto_close_warning', now)
      await postNotice(request, validated ? text.validatedCloseWarning() : text.autoCloseWarning())
    } else if (decision === 'close') {
      const closeNote = board.settings.rules.reopenOnReply
        ? text.autoCloseNoteReopens(days)
        : text.autoCloseNote(days)
      await postNotice(
        request,
        validated ? text.validatedCloseNote(days) : closeNote,
        board.settings.rules.autoCloseNoteInThread,
      )
      changeStage({
        requestId: request.id,
        stage: 'done',
        resolution: validated ? 'resolved' : 'unanswered',
        origin: 'system',
        reason: validated ? text.validatedCloseReason(days) : text.autoCloseReason(days),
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

export async function runRulesTick(now: Date = new Date(), baseUrl = ''): Promise<void> {
  await sweepWriteProposals(now).catch((error: unknown) => console.error('write sweep failed', error))
  for (const board of listBoards()) {
    await runHandoffDigest(board, baseUrl, now).catch((error: unknown) =>
      console.error(`handoff digest failed on board ${board.id}`, error),
    )
    const window = workWindowOf(board.settings.rules)
    if (!inWorkWindow(now, timeZoneOf(board), window.start, window.end)) continue
    for (const run of [
      runNudges,
      runAutoClose,
      runStillNeeded,
      runGroupMentions,
      runReminders,
      resumeAfterSpendingLimit,
    ]) {
      try {
        await run(board, now)
      } catch (error) {
        console.error(`rule failed on board ${board.id}`, error)
      }
    }
  }
}

function replyNoticeOf(event: RequestEvent, board: Board, baseUrl: string): string {
  const { request, activity } = event
  if (isRestricted(board)) {
    const person = personLabel(activity?.actorId ?? request.requesterId, false) ?? ''
    return messages().privateReplyNotice(request.id, person, `${baseUrlOf(baseUrl)}/r/${request.id}`)
  }
  const raw = String(activity?.data.text ?? '')
  const snippet = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
  return messages().replyNotice(request.id, escapeSlackText(request.title), slackMrkdwn(snippet))
}

export async function notifyOwnerOfReply(
  event: RequestEvent,
  baseUrl: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (event.name !== 'request.commented' || event.activity?.voice !== 'requester') return false
  const board = listBoards().find((candidate) => candidate.id === event.request.boardId)
  if (!board?.settings.rules.notifyOwnerOnReply) return false
  const ownerId = event.request.ownerId
  if (!ownerId || ownerId === event.request.requesterId) return false
  if (!shouldNotifyReply(replyNotifiedAt.get(event.request.id), nowMs)) return false
  replyNotifiedAt.set(event.request.id, nowMs)
  await notifier().sendDirectMessage(ownerId, replyNoticeOf(event, board, baseUrl))
  return true
}

export function reopenOnReply(event: RequestEvent): boolean {
  if (event.name !== 'request.commented' || event.activity?.voice !== 'requester') return false
  const { request } = event
  if (request.stage !== 'done' || request.resolution !== 'unanswered') return false
  const board = listBoards().find((candidate) => candidate.id === request.boardId)
  if (!board?.settings.rules.reopenOnReply) return false
  changeStage({
    requestId: request.id,
    stage: 'doing',
    origin: 'system',
    actorId: event.activity.actorId,
    reason: messages().reopenReason(),
  })
  return true
}

export function resetReplyDebounce(): void {
  replyNotifiedAt.clear()
}

export function startRules(config: Config): () => void {
  const phone = config.phoneNotices && phoneNotices(config.baseUrl, phoneSender(config.phoneNotices))
  const stopEvents = onRequestEvent(async (event) => {
    assignFromRotation(event)
    const notices = [
      async () => reopenOnReply(event),
      () => notifyOwnerOfReply(event, config.baseUrl),
      () => notifyRequester(event, config.baseUrl),
      () => notifyOwnerOfAssignment(event, config.baseUrl),
      () => announceHandoff(event, config.baseUrl),
      async () => phone?.onEvent(event),
    ]
    for (const notice of notices) {
      try {
        await notice()
      } catch (error) {
        console.error(`notice failed for ${event.request.id}`, error)
      }
    }
  })
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    runRulesTick(new Date(), config.baseUrl)
      .then(() => phone?.releaseHeld())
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
