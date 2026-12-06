import { boardsWithDirectMessages, findBoardBySlackChannel, getBoard } from '../domain/boards.js'
import {
  findPersonBySlackId,
  getPerson,
  listPeople,
  needsProfile,
  upsertSlackPerson,
} from '../domain/people.js'
import {
  addMessage,
  createRequest,
  findRequestBySlackThread,
  getRequest,
  setActivitySlackTs,
} from '../domain/requests.js'
import type { Activity, RequestEvent } from '../domain/types.js'
import type { Notifier } from '../notify.js'
import type { SlackApi } from './api.js'
import type { Messages } from './messages.js'
import {
  type SlackMessageEvent,
  blockImages,
  blocksText,
  convertMentions,
  escapeSlackText,
  extractMentionIds,
  ignoreReason,
  isAcceptedBotPost,
  isThreadReply,
  slackToPlain,
  titleFromText,
  voiceFor,
} from './text.js'

export interface HandlerDeps {
  api: SlackApi
  baseUrl: string
  botUserId?: string
  messages: Messages
}

const MIRRORED_ORIGINS = new Set<Activity['origin']>(['board', 'agent', 'api'])

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

export function createHandlers(deps: HandlerDeps) {
  const { api, messages } = deps
  const baseUrl = deps.baseUrl.endsWith('/') ? deps.baseUrl.slice(0, -1) : deps.baseUrl
  const pending = new Map<string, Set<Promise<unknown>>>()

  function track(requestId: string, work: Promise<unknown>): void {
    const set = pending.get(requestId) ?? new Set()
    pending.set(requestId, set)
    set.add(work)
    const release = () => {
      set.delete(work)
      if (set.size === 0) pending.delete(requestId)
    }
    work.then(release, release)
  }

  async function waitForPending(requestId: string): Promise<void> {
    const set = pending.get(requestId)
    if (set) await Promise.allSettled([...set])
  }

  async function ensurePerson(slackUserId: string): Promise<string> {
    const existing = findPersonBySlackId(slackUserId)
    if (existing && !needsProfile(existing)) return existing.id
    let profile: Awaited<ReturnType<SlackApi['fetchProfile']>>
    try {
      profile = await api.fetchProfile(slackUserId)
    } catch (error) {
      console.error('could not fetch slack profile', errorText(error))
    }
    if (existing && !profile) return existing.id
    return upsertSlackPerson({
      slackUserId,
      name: profile?.name ?? slackUserId,
      email: profile?.email,
      avatarUrl: profile?.avatarUrl,
    }).id
  }

  async function plainText(text: string): Promise<string> {
    const names = new Map<string, string>()
    for (const id of extractMentionIds(text)) {
      const personId = await ensurePerson(id)
      const person = getPerson(personId)
      if (person) names.set(id, person.name)
    }
    return slackToPlain(text, names).trim()
  }

  function attachmentsOf(event: SlackMessageEvent) {
    const files = (event.files ?? [])
      .filter((file) => file.url_private)
      .map((file) => ({
        name: file.name ?? 'file',
        url: file.url_private as string,
        mimetype: file.mimetype,
      }))
    return [...files, ...blockImages(event.blocks)]
  }

  async function confirm(channel: string, threadTs: string, text: string): Promise<void> {
    try {
      await api.postMessage({ channel, threadTs, text })
    } catch (error) {
      console.error('could not post confirmation', errorText(error))
    }
  }

  async function handleReply(event: SlackMessageEvent): Promise<void> {
    const request = findRequestBySlackThread(event.channel, event.thread_ts as string)
    if (!request) return
    await waitForPending(request.id)
    const authorId = await ensurePerson(event.user as string)
    const text = await plainText(event.text ?? '')
    addMessage({
      requestId: request.id,
      text,
      voice: voiceFor(authorId, request),
      actorId: authorId,
      origin: 'slack',
      slackTs: event.ts,
      attachments: attachmentsOf(event),
    })
  }

  async function intake(event: SlackMessageEvent, boardId: string, source: 'channel' | 'dm'): Promise<void> {
    const requesterId = await ensurePerson(event.user as string)
    const text = await plainText(blocksText(event.blocks) || event.text || '')
    const files = attachmentsOf(event)
    const description = [text, ...files.map((file) => messages.attachmentLine(file.name, file.url))]
      .filter((part) => part.length > 0)
      .join('\n\n')
    if (findRequestBySlackThread(event.channel, event.ts)) return
    const request = createRequest({
      boardId,
      title: titleFromText(text, messages.untitled),
      description,
      requesterId,
      slack: { channel: event.channel, threadTs: event.ts, source },
      origin: 'slack',
    })
    await confirm(event.channel, event.ts, messages.requestCreated(request.id, `${baseUrl}/r/${request.id}`))
  }

  async function handleChannel(event: SlackMessageEvent): Promise<void> {
    const board = findBoardBySlackChannel(event.channel)
    if (!board) return
    await intake(event, board.id, 'channel')
  }

  async function handleDirect(event: SlackMessageEvent): Promise<void> {
    const board = boardsWithDirectMessages()[0]
    if (!board) {
      await confirm(event.channel, event.ts, messages.directMessagesDisabled)
      return
    }
    await intake(event, board.id, 'dm')
  }

  function acceptsBotPost(event: SlackMessageEvent): boolean {
    const accepted = findBoardBySlackChannel(event.channel)?.settings.inputs.slackBotUserIds ?? []
    return accepted.length > 0 && isAcceptedBotPost(event, accepted)
  }

  async function onMessage(event: SlackMessageEvent): Promise<void> {
    if (ignoreReason(event, deps.botUserId, { acceptBot: acceptsBotPost(event) })) return
    try {
      if (isThreadReply(event)) await handleReply(event)
      else if (event.channel_type === 'im') await handleDirect(event)
      else await handleChannel(event)
    } catch (error) {
      console.error('slack message handler failed', errorText(error))
    }
  }

  async function mirrorComment(event: RequestEvent): Promise<void> {
    const { request, activity } = event
    if (activity?.kind !== 'message' || activity.slackTs) return
    if (!MIRRORED_ORIGINS.has(activity.origin) || !request.slack) return
    const slack = request.slack
    const actor = activity.actorId ? getPerson(activity.actorId) : undefined
    const rawText = typeof activity.data.text === 'string' ? activity.data.text : ''
    const attachments = Array.isArray(activity.data.attachments)
      ? (activity.data.attachments as { name?: string; url?: string }[])
      : []
    const links = attachments
      .filter((item) => item.url)
      .map((item) => messages.attachmentLine(item.name ?? 'file', item.url as string))
    const text = [convertMentions(escapeSlackText(rawText), listPeople()), ...links]
      .filter((part) => part.trim().length > 0)
      .join('\n')
    if (text.length === 0) return
    const asBot = activity.voice === 'agent' || slack.source === 'dm' || !actor?.slackUserToken
    const agent = activity.voice === 'agent' ? getBoard(request.boardId)?.settings.agent : undefined

    const work = (async () => {
      let ts: string | undefined
      if (!asBot && actor?.slackUserToken) {
        try {
          ts = await api.postMessage({
            channel: slack.channel,
            threadTs: slack.threadTs,
            text,
            token: actor.slackUserToken,
          })
        } catch (error) {
          console.error('could not post as the person, falling back to the bot', errorText(error))
        }
      }
      if (!ts) {
        ts = await api.postMessage({
          channel: slack.channel,
          threadTs: slack.threadTs,
          text,
          username: activity.voice === 'agent' ? agent?.slackUsername : actor?.name,
          iconUrl: activity.voice === 'agent' ? agent?.slackIconUrl : actor?.avatarUrl,
        })
      }
      if (ts) setActivitySlackTs(activity.id, ts)
    })()
    track(request.id, work)
    await work
  }

  async function mirrorClosed(event: RequestEvent): Promise<void> {
    const { request } = event
    if (!request.slack) return
    if (getBoard(request.boardId)?.settings.rules?.closeNoticeInThread === false) return
    const actor = event.actorId ? getPerson(event.actorId) : undefined
    await api.postMessage({
      channel: request.slack.channel,
      threadTs: request.slack.threadTs,
      text: messages.requestClosed(request.resolution, actor?.name),
    })
  }

  async function onRequestEvent(event: RequestEvent): Promise<void> {
    if (event.name === 'request.commented') await mirrorComment(event)
    else if (event.name === 'request.closed') await mirrorClosed(event)
  }

  const notifier: Notifier = {
    async sendDirectMessage(personId, text) {
      const person = getPerson(personId)
      if (!person?.slackUserId) return
      const channel = await api.openDirectMessage(person.slackUserId)
      if (channel) await api.postMessage({ channel, text })
    },
    async postToRequestThread(requestId, text) {
      const request = getRequest(requestId)
      if (!request?.slack) return
      await api.postMessage({ channel: request.slack.channel, threadTs: request.slack.threadTs, text })
    },
  }

  return { onMessage, onRequestEvent, notifier }
}
