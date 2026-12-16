import { postsSlackNotices } from '../domain/boards.js'
import { getPerson } from '../domain/people.js'
import { addInternalNote, getRequest, listActivities, listRequests } from '../domain/requests.js'
import type { Activity, Board, BoardEscalation, Request } from '../domain/types.js'
import { notifier } from '../notify.js'
import { escapeSlackText } from '../slack/text.js'
import { messages } from './i18n.js'
import { addMark, latestMark } from './marks.js'
import { businessDaysBetween, localParts } from './time.js'

const MENTION_MARK = 'group_mention'
const AWAY_MARK = 'group_mention_away'

export function slackMentionOf(escalation: BoardEscalation): string {
  const id = escalation.slackMention
  return id.startsWith('S') ? `<!subteam^${id}>` : `<@${id}>`
}

export function awayUntilOf(board: Board, personId: string, now: Date): string | undefined {
  const member = board.settings.rotation.find((candidate) => candidate.personId === personId)
  if (!member?.awayUntil) return undefined
  return new Date(member.awayUntil).getTime() > now.getTime() ? member.awayUntil : undefined
}

function teamTurnStart(request: Request, activities: Activity[], agentOn: boolean): string | undefined {
  let lastTeamAt: string | undefined
  let lastHandoffAt: string | undefined
  for (const activity of activities) {
    if (activity.kind === 'message' && activity.voice === 'team') lastTeamAt = activity.at
    if (activity.kind === 'handoff') lastHandoffAt = activity.at
  }
  const firstRequesterAfterTeam = lastTeamAt
    ? activities.find(
        (activity) =>
          activity.kind === 'message' &&
          activity.voice === 'requester' &&
          activity.at > (lastTeamAt as string),
      )?.at
    : undefined
  if (agentOn) {
    const handoffOpen =
      lastHandoffAt && (!lastTeamAt || lastHandoffAt > lastTeamAt) ? lastHandoffAt : undefined
    const candidates = [handoffOpen, firstRequesterAfterTeam].filter((value): value is string =>
      Boolean(value),
    )
    if (!lastTeamAt && !lastHandoffAt && !request.ownerId) return undefined
    if (!lastTeamAt && !lastHandoffAt) return request.createdAt
    return candidates.sort()[0]
  }
  return lastTeamAt ? firstRequesterAfterTeam : request.createdAt
}

export function waitingOnTeamSince(
  request: Request,
  activities: Activity[],
  agentOn: boolean,
): string | undefined {
  if (request.stage === 'done' || request.stage === 'waiting_requester') return undefined
  if (request.lastVoice === 'team') return undefined
  return teamTurnStart(request, activities, agentOn)
}

async function postMention(request: Request, text: string): Promise<void> {
  if (postsSlackNotices(request.boardId)) await notifier().postToRequestThread(request.id, text)
  addInternalNote(request.id, messages().noticeRecord(text))
}

export async function runGroupMentions(board: Board, now: Date): Promise<void> {
  const escalation = board.settings.rules.escalation
  if (!escalation) return
  const days = escalation.afterBusinessDays ?? 1
  const timeZone = board.settings.rules.timeZone ?? 'UTC'
  const agentOn = board.settings.agent?.enabled === true
  for (const request of listRequests({ boardId: board.id, open: true, limit: 10_000 })) {
    const since = waitingOnTeamSince(request, listActivities(request.id), agentOn)
    if (!since || businessDaysBetween(new Date(since), now, timeZone) < days) continue
    const last = latestMark(request.id, MENTION_MARK)
    if (last && last >= since) continue
    addMark(request.id, MENTION_MARK, now)
    await postMention(request, messages().groupWaiting(slackMentionOf(escalation), days))
  }
}

function shortDate(iso: string, timeZone: string): string {
  const [year, month, day] = localParts(new Date(iso), timeZone).dateKey.split('-')
  return messages().shortDate(day as string, month as string, year as string)
}

export async function mentionGroupForAwayOwner(
  requestId: string,
  board: Board,
  ownerId: string,
  awayUntil: string,
  now: Date = new Date(),
): Promise<boolean> {
  const escalation = board.settings.rules.escalation
  const request = getRequest(requestId)
  if (!escalation || !request || request.stage === 'done') return false
  const last = latestMark(request.id, AWAY_MARK)
  if (last && now.getTime() - new Date(last).getTime() < 60 * 60_000) return false
  addMark(request.id, AWAY_MARK, now)
  addMark(request.id, MENTION_MARK, now)
  const owner = escapeSlackText(getPerson(ownerId)?.name ?? ownerId)
  const until = shortDate(awayUntil, board.settings.rules.timeZone ?? 'UTC')
  await postMention(request, messages().groupOwnerAway(slackMentionOf(escalation), owner, until))
  return true
}
