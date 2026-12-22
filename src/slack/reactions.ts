import { getBoard } from '../domain/boards.js'
import { findPersonBySlackId, getPerson } from '../domain/people.js'
import { boardReactions, listActivities, setBoardReaction } from '../domain/requests.js'
import type { Activity, Request } from '../domain/types.js'
import type { SlackApi, SlackReaction } from './api.js'
import { boardBotToken } from './board-app.js'
import { slackDirectory, slackErrorCode } from './directory.js'

const THREAD_TTL_MS = 20_000
const MAX_CACHED_THREADS = 500

export interface ReactionView {
  name: string
  people: { id: string; name: string }[]
  mine: boolean
}

export interface SlackThreadState {
  botUserId?: string
  byTs: ReadonlyMap<string, SlackReaction[]>
}

export interface SlackReactions {
  read(request: Request): Promise<SlackThreadState>
  set(request: Request, ts: string, name: string, on: boolean): Promise<void>
}

function tokensOf(request: Request): (string | undefined)[] {
  const token = boardBotToken(request.boardId)
  return token ? [token, undefined] : [undefined]
}

export function createSlackReactions(api: SlackApi, now: () => number = Date.now): SlackReactions {
  const threads = new Map<string, { at: number; state: Promise<SlackThreadState> }>()
  const bots = new Map<string, Promise<string | undefined>>()

  function botUserId(token: string | undefined): Promise<string | undefined> {
    const key = token ?? ''
    const known = bots.get(key)
    if (known) return known
    const loaded = Promise.resolve(api.botUserId?.(token)).catch(() => {
      bots.delete(key)
      return undefined
    })
    bots.set(key, loaded)
    return loaded
  }

  async function load(request: Request): Promise<SlackThreadState> {
    const slack = request.slack
    if (!slack || !api.threadReactions) return { byTs: new Map() }
    for (const token of tokensOf(request)) {
      try {
        const [found, bot] = await Promise.all([
          api.threadReactions(slack.channel, slack.threadTs, token),
          botUserId(token),
        ])
        return { botUserId: bot, byTs: new Map(found.map((item) => [item.ts, item.reactions])) }
      } catch (error) {
        console.error(`could not read the reactions of ${request.id}`, slackErrorCode(error))
      }
    }
    return { byTs: new Map() }
  }

  return {
    read(request) {
      const cached = threads.get(request.id)
      if (cached && now() - cached.at < THREAD_TTL_MS) return cached.state
      threads.delete(request.id)
      const oldest = threads.size >= MAX_CACHED_THREADS ? threads.keys().next().value : undefined
      if (oldest) threads.delete(oldest)
      const state = load(request)
      threads.set(request.id, { at: now(), state })
      return state
    },
    async set(request, ts, name, on) {
      if (!request.slack || !api.setReaction) return
      for (const token of tokensOf(request)) {
        try {
          await api.setReaction({
            channel: request.slack.channel,
            ts,
            name,
            on,
            ...(token ? { token } : {}),
          })
          break
        } catch (error) {
          const code = slackErrorCode(error)
          if (code === 'already_reacted' || code === 'no_reaction') break
          console.error(`could not send the reaction of ${request.id} to Slack`, code)
        }
      }
      threads.delete(request.id)
    },
  }
}

let current: SlackReactions | undefined

export function setSlackReactions(next: SlackReactions | undefined): void {
  current = next
}

export function takesReactions(activity: Activity): boolean {
  return activity.kind === 'message' || activity.kind === 'created'
}

function slackTsOf(request: Request, activity: Activity): string | undefined {
  return activity.kind === 'created' ? request.slack?.threadTs : activity.slackTs
}

function slackPerson(slackUserId: string): { id: string; name: string } {
  const person = findPersonBySlackId(slackUserId)
  if (person) return { id: person.id, name: person.name }
  const member = slackDirectory()
    ?.knownMembers()
    .find((candidate) => candidate.slackUserId === slackUserId)
  return { id: `slack:${slackUserId}`, name: member?.name ?? '' }
}

function merge(input: {
  activity: Activity
  slack: SlackReaction[]
  bot: { userId?: string; name: string }
  viewerId: string
}): ReactionView[] {
  const { activity, slack, bot, viewerId } = input
  const board = boardReactions(activity)
  const names = new Set([...slack.map((reaction) => reaction.name), ...Object.keys(board)])
  return [...names].map((name): ReactionView => {
    const here = board[name] ?? []
    const people = new Map<string, { id: string; name: string }>()
    for (const user of slack.find((reaction) => reaction.name === name)?.users ?? []) {
      if (user === bot.userId && here.length > 0) continue
      const person = user === bot.userId ? { id: 'bot', name: bot.name } : slackPerson(user)
      people.set(person.id, person)
    }
    for (const id of here) people.set(id, { id, name: getPerson(id)?.name ?? id })
    return { name, people: [...people.values()], mine: here.includes(viewerId) }
  })
}

export async function requestReactions(
  request: Request,
  viewerId: string,
): Promise<Record<string, ReactionView[]>> {
  const state: SlackThreadState = (await current?.read(request)) ?? { byTs: new Map() }
  const botName = getBoard(request.boardId)?.settings.agent?.name || 'Propolis'
  const views: Record<string, ReactionView[]> = {}
  for (const activity of listActivities(request.id).filter(takesReactions)) {
    const ts = slackTsOf(request, activity)
    const merged = merge({
      activity,
      slack: (ts && state.byTs.get(ts)) || [],
      bot: { userId: state.botUserId, name: botName },
      viewerId,
    })
    if (merged.length > 0) views[activity.id] = merged
  }
  return views
}

export async function react(input: {
  request: Request
  activity: Activity
  personId: string
  name: string
  on: boolean
}): Promise<void> {
  const { request, activity, personId, name, on } = input
  const before = (boardReactions(activity)[name] ?? []).length
  const after = (boardReactions(setBoardReaction(activity, name, personId, on))[name] ?? []).length
  const ts = slackTsOf(request, activity)
  if (!ts || before > 0 === after > 0) return
  await current?.set(request, ts, name, after > 0)
}
