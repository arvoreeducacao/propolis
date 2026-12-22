import { fileDetail } from '../agents/attachments.js'
import { intakeTriageApplies, triageIntake } from '../agents/triage.js'
import {
  boardsWithDirectMessages,
  directMessageChannel,
  findBoardBySlackChannel,
  getBoard,
  postsSlackNotices,
} from '../domain/boards.js'
import {
  findPersonByEmail,
  findPersonBySlackId,
  getPerson,
  listPeople,
  needsProfile,
  upsertEmailPerson,
  upsertSlackPerson,
} from '../domain/people.js'
import {
  addMessage,
  bindSlackThread,
  createRequest,
  createRequestOnce,
  type ExternalReference,
  findRequestByExternalReference,
  findRequestBySlackThread,
  getRequest,
  setActivitySlackTs,
} from '../domain/requests.js'
import type { Activity, Attachment, Board, Request, RequestEvent, UnreadableFile } from '../domain/types.js'
import type { Notifier, NudgeItem } from '../notify.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import type { WriteProposal } from '../writes/proposals.js'
import { type PostInput, SLACK_MARKDOWN_LIMIT, type SlackApi } from './api.js'
import { approvalCard } from './approval-card.js'
import { boardBotToken } from './board-app.js'
import { cardImages, requestCard } from './card.js'
import { slackDirectory } from './directory.js'
import type { Messages } from './messages.js'
import {
  blockImages,
  blocksText,
  convertMentions,
  emailFileOf,
  emailSender,
  emailSubject,
  escapeSlackText,
  extractMentionIds,
  ignoreReason,
  isAcceptedBotPost,
  isAppReply,
  isEmailFile,
  isEmailPost,
  isThreadReply,
  type MentionCandidate,
  mentionsUser,
  quoteForSlack,
  type SlackFile,
  type SlackMessageEvent,
  slackToPlain,
  titleFromText,
  voiceFor,
} from './text.js'
import { writeCard } from './write-card.js'

export interface PendingWork {
  track(requestId: string, work: Promise<unknown>): void
  wait(requestId: string): Promise<void>
}

export function createPendingWork(): PendingWork {
  const pending = new Map<string, Set<Promise<unknown>>>()
  return {
    track(requestId, work) {
      const set = pending.get(requestId) ?? new Set()
      pending.set(requestId, set)
      set.add(work)
      const release = () => {
        set.delete(work)
        if (set.size === 0) pending.delete(requestId)
      }
      work.then(release, release)
    },
    async wait(requestId) {
      const set = pending.get(requestId)
      if (set) await Promise.allSettled([...set])
    },
  }
}

export interface HandlerDeps {
  api: SlackApi
  baseUrl: string
  botUserId?: string
  messages: Messages
  board?: string
  hostedBoards?: ReadonlySet<string>
  pending?: PendingWork
  cardImageWaits?: number[]
  fileInfoWaits?: number[]
  triageFetch?: typeof fetch
}

export interface BoardSender {
  token?: string
  username?: string
  iconUrl?: string
}

export function senderFor(boardId: string): BoardSender {
  const token = boardBotToken(boardId)
  if (token) return { token }
  const agent = getBoard(boardId)?.settings.agent
  if (!agent?.enabled || !agent.slackUsername) return {}
  return { username: agent.slackUsername, ...(agent.slackIconUrl ? { iconUrl: agent.slackIconUrl } : {}) }
}

export const RESOLVE_ACTION = 'propolis_resolve'
export const PASS_ACTION = 'propolis_pass'
export const OPEN_REQUEST_ACTION = 'propolis_open_request'

function nudgeButton(
  text: string,
  actionId: string,
  value: string,
  primary = false,
): Record<string, unknown> {
  return {
    type: 'button',
    action_id: actionId,
    text: { type: 'plain_text', text },
    value,
    ...(primary ? { style: 'primary' } : {}),
  }
}

export function nudgeBlocks(text: string, items: NudgeItem[]): Record<string, unknown>[] {
  const labels = ruleMessages()
  const blocks: Record<string, unknown>[] = [{ type: 'section', text: { type: 'mrkdwn', text } }]
  for (const item of items) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: item.line } })
    blocks.push({
      type: 'actions',
      block_id: `nudge:${item.requestId}`,
      elements: [
        nudgeButton(labels.resolveButton, RESOLVE_ACTION, item.requestId, true),
        ...(item.canPass ? [nudgeButton(labels.passButton, PASS_ACTION, item.requestId)] : []),
      ],
    })
  }
  return blocks
}

const MIRRORED_ORIGINS = new Set<Activity['origin']>(['board', 'agent', 'api'])
const DIRECT_MESSAGE_ORIGIN = 'slack-dm'
const MAX_FORWARDED_FILE_BYTES = 50 * 1024 * 1024
const CARD_IMAGE_WAITS = [2000, 4000, 8000, 16000]
const FILE_INFO_WAITS = [1000, 3000, 6000]

function directMessageReference(channel: string, ts: string): ExternalReference {
  return { origin: DIRECT_MESSAGE_ORIGIN, reference: `${channel}:${ts}` }
}

function isDirectMessageChannel(channel: string): boolean {
  return channel.startsWith('D')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

export function createHandlers(deps: HandlerDeps) {
  const { api, messages } = deps
  const baseUrl = deps.baseUrl.endsWith('/') ? deps.baseUrl.slice(0, -1) : deps.baseUrl
  const pending = deps.pending ?? createPendingWork()
  const redirecting = new Set<string>()
  const personLookups = new Map<string, Promise<boolean>>()

  function serves(boardId: string): boolean {
    return deps.board ? boardId === deps.board : !deps.hostedBoards?.has(boardId)
  }

  function directMessageBoard(): Board | undefined {
    const boards = boardsWithDirectMessages()
    if (deps.board) return boards.find((candidate) => candidate.id === deps.board)
    return boards.find((candidate) => !candidate.settings.inputs.slackApp)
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

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  function isPartialFile(file: SlackFile): boolean {
    return !file.url_private || file.file_access === 'check_file_info'
  }

  async function lookUpFile(file: SlackFile, boardId: string): Promise<SlackFile> {
    if (!isPartialFile(file) || !file.id || !api.fileInfo) return file
    const token = boardBotToken(boardId)
    const waits = deps.fileInfoWaits ?? FILE_INFO_WAITS
    let merged = file
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      if (attempt > 0) await sleep(waits[attempt - 1] ?? 0)
      const info = await api.fileInfo(file.id, token).catch(() => undefined)
      if (info) merged = { ...merged, ...info, file_access: undefined }
      if (merged.url_private) return merged
    }
    return merged
  }

  function unreadableReason(file: SlackFile): string {
    const state = [file.file_access, file.mode].filter((part) => part).join(', ')
    return `Slack showed the file but gave no download address for it${state ? ` (${state})` : ''}.`
  }

  async function resolveFiles(
    event: SlackMessageEvent,
    boardId: string,
  ): Promise<{ files: SlackFile[]; unreadable: UnreadableFile[] }> {
    const files: SlackFile[] = []
    const unreadable: UnreadableFile[] = []
    for (const original of event.files ?? []) {
      const file = await lookUpFile(original, boardId)
      if (file.url_private) {
        files.push(file)
        continue
      }
      unreadable.push({
        name: file.name ?? 'file',
        ...(file.mimetype ? { mimetype: file.mimetype } : {}),
        ...(file.size !== undefined ? { size: file.size } : {}),
        reason: unreadableReason(file),
      })
    }
    return { files, unreadable }
  }

  function toAttachments(files: SlackFile[], event: SlackMessageEvent): Attachment[] {
    const attachments = files.map((file) => ({
      name: file.name ?? 'file',
      url: file.url_private as string,
      ...(file.mimetype ? { mimetype: file.mimetype } : {}),
      ...(file.size !== undefined ? { size: file.size } : {}),
    }))
    return [...attachments, ...blockImages(event.blocks)]
  }

  function unreadableLines(unreadable: UnreadableFile[]): string[] {
    return unreadable.map((file) => messages.attachmentUnavailable(file.name, fileDetail(file)))
  }

  async function confirm(
    channel: string,
    threadTs: string,
    text: string,
    sender: BoardSender = {},
  ): Promise<void> {
    try {
      await api.postMessage({ channel, threadTs, text, ...sender })
    } catch (error) {
      console.error('could not post confirmation', errorText(error))
    }
  }

  function summonsAgent(event: SlackMessageEvent): boolean {
    return mentionsUser(event.text, deps.botUserId)
  }

  function takesThreadReplies(channel: string): boolean {
    return findBoardBySlackChannel(channel)?.settings.inputs.slackThreadReplies === true
  }

  async function summonIntoThread(event: SlackMessageEvent): Promise<void> {
    const board = findBoardBySlackChannel(event.channel)
    if (!board || !serves(board.id) || !board.settings.agent?.enabled) return
    const threadTs = event.thread_ts as string
    const root = await api.threadRoot?.(event.channel, threadTs).catch((error) => {
      console.error('could not read the thread root', errorText(error))
      return undefined
    })
    await intake(event, board.id, 'channel', { threadTs, rootText: root ? await plainText(root) : undefined })
  }

  async function handleReply(event: SlackMessageEvent): Promise<void> {
    const request = findRequestBySlackThread(event.channel, event.thread_ts as string)
    if (!request) {
      const redirected = findRequestByExternalReference(
        directMessageReference(event.channel, event.thread_ts as string),
      )
      if (redirected && serves(redirected.boardId)) await forwardDirectReply(event, redirected)
      else if (!redirected && (summonsAgent(event) || takesThreadReplies(event.channel)))
        await summonIntoThread(event)
      return
    }
    if (!serves(request.boardId)) return
    await pending.wait(request.id)
    const authorId = await ensurePerson(event.user as string)
    const text = await plainText(event.text ?? '')
    const { files, unreadable } = await resolveFiles(event, request.boardId)
    addMessage({
      requestId: request.id,
      text,
      voice: voiceFor(authorId, request),
      actorId: authorId,
      origin: 'slack',
      slackTs: event.ts,
      attachments: toAttachments(files, event),
      unreadableFiles: unreadable,
      summoned: summonsAgent(event),
    })
  }

  async function emailIntake(event: SlackMessageEvent, boardId: string): Promise<void> {
    const original = emailFileOf(event) as SlackFile
    const email = await lookUpFile(
      { ...original, file_access: original.file_access ?? 'check_file_info' },
      boardId,
    )
    const { address, name } = emailSender({ ...original, ...email, from: email.from ?? original.from })
    const sender = address ? (name ? `${name} <${address}>` : address) : (name ?? messages.untitled)
    const requesterId = address
      ? (findPersonByEmail(address) ?? upsertEmailPerson({ email: address, name: name ?? address })).id
      : event.user
        ? await ensurePerson(event.user)
        : upsertEmailPerson({ email: 'unknown@email.invalid', name: sender }).id
    const subject = emailSubject(email.subject ?? original.subject)
    const body = (
      email.plain_text ??
      original.plain_text ??
      email.preview_plain_text ??
      original.preview_plain_text ??
      ''
    ).trim()
    const resolved = await resolveFiles(
      { ...event, files: (event.files ?? []).filter((file) => !isEmailFile(file)) },
      boardId,
    )
    const files = toAttachments(resolved.files, event)
    const description = [
      messages.emailFrom(sender),
      subject,
      body,
      ...files.map((file) => messages.attachmentLine(file.name, file.url)),
      ...unreadableLines(resolved.unreadable),
    ]
      .filter((part) => part.length > 0)
      .join('\n\n')
    if (findRequestBySlackThread(event.channel, event.ts)) return
    const request = createRequest({
      boardId,
      title: titleFromText(subject || body, messages.untitled),
      description,
      requesterId,
      slack: { channel: event.channel, threadTs: event.ts, source: 'channel' },
      attachments: files,
      origin: 'slack',
    })
    if (!postsSlackNotices(boardId)) return
    await confirm(
      event.channel,
      event.ts,
      messages.requestCreated(request.id, `${baseUrl}/r/${request.id}`),
      senderFor(boardId),
    )
  }

  async function notARequest(
    event: SlackMessageEvent,
    boardId: string,
    requesterId: string,
    text: string,
    hasFiles: boolean,
  ): Promise<boolean> {
    if (acceptsBotPost(event) || summonsAgent(event)) return false
    const board = getBoard(boardId)
    const agent = board?.settings.agent
    if (!intakeTriageApplies(agent)) return false
    const verdict = await triageIntake(
      agent,
      {
        boardName: board?.name ?? boardId,
        authorName: getPerson(requesterId)?.name ?? requesterId,
        text,
        hasFiles,
      },
      { fetchImpl: deps.triageFetch },
    )
    if (verdict.wake) return false
    console.info(
      'slack message held by intake triage',
      JSON.stringify({
        boardId,
        channel: event.channel,
        ts: event.ts,
        question: verdict.question,
        probability: verdict.probability,
        model: verdict.model,
      }),
    )
    return true
  }

  async function intake(
    event: SlackMessageEvent,
    boardId: string,
    source: 'channel' | 'dm',
    thread?: { threadTs: string; rootText?: string },
  ): Promise<void> {
    if (source === 'channel' && !thread && isEmailPost(event)) {
      await emailIntake(event, boardId)
      return
    }
    const token = boardBotToken(boardId)
    const requesterId = await ensurePerson(event.user as string)
    const text = await plainText(blocksText(event.blocks) || event.text || '')
    const resolved = await resolveFiles(event, boardId)
    const files = toAttachments(resolved.files, event)
    const description = [
      text,
      ...(thread?.rootText ? [quoteForSlack(thread.rootText)] : []),
      ...files.map((file) => messages.attachmentLine(file.name, file.url)),
      ...unreadableLines(resolved.unreadable),
    ]
      .filter((part) => part.length > 0)
      .join('\n\n')
    const hasFiles = resolved.files.length > 0 || resolved.unreadable.length > 0
    if (source === 'channel' && (await notARequest(event, boardId, requesterId, text, hasFiles))) return
    const threadTs = thread?.threadTs ?? event.ts
    if (findRequestBySlackThread(event.channel, threadTs)) {
      if (thread) await handleReply(event)
      return
    }
    const request = createRequest({
      boardId,
      title: titleFromText(thread?.rootText || text, messages.untitled),
      description,
      requesterId,
      slack: { channel: event.channel, threadTs, source },
      attachments: files,
      origin: 'slack',
    })
    if (!postsSlackNotices(boardId)) return
    await confirm(
      event.channel,
      threadTs,
      messages.requestCreated(request.id, `${baseUrl}/r/${request.id}`),
      source === 'dm' ? (token ? { token } : {}) : senderFor(boardId),
    )
  }

  async function forwardFiles(resolved: SlackFile[], channel: string, threadTs: string) {
    const files = resolved.filter((file) => file.url_private && (file.size ?? 0) <= MAX_FORWARDED_FILE_BYTES)
    if (files.length === 0) return []
    const downloaded: { name: string; data: Uint8Array }[] = []
    for (const file of files) {
      const data = await api
        .downloadFile(file.url_private as string, MAX_FORWARDED_FILE_BYTES)
        .catch((error) => console.error('could not download a direct message file', errorText(error)))
      if (data) downloaded.push({ name: file.name ?? 'file', data })
    }
    if (downloaded.length === 0) return []
    try {
      return await api.uploadFiles({
        channel,
        threadTs,
        comment: messages.attachmentsForwarded,
        files: downloaded,
      })
    } catch (error) {
      console.error('could not forward direct message files', errorText(error))
      return []
    }
  }

  async function forwardDirectReply(event: SlackMessageEvent, request: Request): Promise<void> {
    if (!request.slack) return
    await pending.wait(request.id)
    const authorId = await ensurePerson(event.user as string)
    const text = await plainText(event.text ?? '')
    const resolved = await resolveFiles(event, request.boardId)
    const forwarded = await forwardFiles(resolved.files, request.slack.channel, request.slack.threadTs)
    const activity = addMessage({
      requestId: request.id,
      text,
      voice: voiceFor(authorId, request),
      actorId: authorId,
      origin: 'slack',
      attachments: forwarded.length > 0 ? forwarded : toAttachments(resolved.files, event),
      unreadableFiles: resolved.unreadable,
    })
    const current = getRequest(request.id)
    if (activity && current && text.length > 0) {
      await mirrorComment(
        { name: 'request.commented', request: current, activity },
        { withAttachments: false },
      )
    }
  }

  async function redirectDirect(event: SlackMessageEvent, boardId: string, channel: string): Promise<void> {
    const reference = directMessageReference(event.channel, event.ts)
    const key = `${reference.origin}:${reference.reference}`
    if (redirecting.has(key) || findRequestByExternalReference(reference)) return
    redirecting.add(key)
    try {
      const slackText = blocksText(event.blocks) || event.text || ''
      let rootTs: string | undefined
      try {
        rootTs = await api.postMessage({
          channel,
          text: messages.directMessageRoot(
            event.user as string,
            quoteForSlack(slackText.trim() || messages.attachmentsOnly),
          ),
          ...senderFor(boardId),
        })
      } catch (error) {
        console.error('could not open the direct message in the board channel', errorText(error))
      }
      if (!rootTs) {
        await intake(event, boardId, 'dm')
        return
      }
      const requesterId = await ensurePerson(event.user as string)
      const text = await plainText(slackText)
      const resolved = await resolveFiles(event, boardId)
      const forwarded = await forwardFiles(resolved.files, channel, rootTs)
      const files =
        forwarded.length > 0
          ? [...forwarded, ...blockImages(event.blocks)]
          : toAttachments(resolved.files, event)
      const description = [
        text,
        ...files.map((file) => messages.attachmentLine(file.name, file.url)),
        ...unreadableLines(resolved.unreadable),
      ]
        .filter((part) => part.length > 0)
        .join('\n\n')
      const { request, created } = createRequestOnce({
        boardId,
        title: titleFromText(text, messages.untitled),
        description,
        requesterId,
        slack: { channel, threadTs: rootTs, source: 'dm' },
        attachments: files,
        origin: 'slack',
        externalReference: reference,
      })
      if (!created) return
      await confirm(
        channel,
        rootTs,
        messages.requestCreated(request.id, `${baseUrl}/r/${request.id}`),
        senderFor(boardId),
      )
      const threadUrl = await api.permalink(channel, rootTs).catch(() => undefined)
      await confirm(event.channel, event.ts, messages.directMessageMoved(request.id, channel, threadUrl))
    } finally {
      redirecting.delete(key)
    }
  }

  async function handleChannel(event: SlackMessageEvent): Promise<void> {
    const board = findBoardBySlackChannel(event.channel)
    if (!board || !serves(board.id)) return
    await intake(event, board.id, 'channel')
  }

  async function handleDirect(event: SlackMessageEvent): Promise<void> {
    const board = directMessageBoard()
    if (!board) {
      if (deps.board && !postsSlackNotices(deps.board)) return
      await confirm(event.channel, event.ts, messages.directMessagesDisabled)
      return
    }
    const channel = directMessageChannel(board)
    if (channel) await redirectDirect(event, board.id, channel)
    else await intake(event, board.id, 'dm')
  }

  function acceptsBotPost(event: SlackMessageEvent): boolean {
    const accepted = findBoardBySlackChannel(event.channel)?.settings.inputs.slackBotUserIds ?? []
    return accepted.length > 0 && isAcceptedBotPost(event, accepted)
  }

  function isPerson(slackUserId: string): Promise<boolean> {
    const known = personLookups.get(slackUserId)
    if (known) return known
    const lookup = api
      .fetchProfile(slackUserId)
      .then((profile) => profile !== undefined && profile.isBot !== true)
      .catch((error) => {
        personLookups.delete(slackUserId)
        console.error('could not tell a person from a bot', errorText(error))
        return false
      })
    personLookups.set(slackUserId, lookup)
    return lookup
  }

  async function isPersonReplyThroughApp(event: SlackMessageEvent): Promise<boolean> {
    return isAppReply(event) && (await isPerson(event.user as string))
  }

  function acceptsEmailPost(event: SlackMessageEvent): boolean {
    return (
      event.channel_type !== 'im' &&
      isEmailPost(event) &&
      findBoardBySlackChannel(event.channel) !== undefined
    )
  }

  async function onMessage(event: SlackMessageEvent): Promise<void> {
    if (
      ignoreReason(event, deps.botUserId, {
        acceptBot: acceptsBotPost(event) || (await isPersonReplyThroughApp(event)),
        acceptEmail: acceptsEmailPost(event),
      })
    )
      return
    try {
      if (isThreadReply(event)) await handleReply(event)
      else if (event.channel_type === 'im') await handleDirect(event)
      else await handleChannel(event)
    } catch (error) {
      console.error('slack message handler failed', errorText(error))
    }
  }

  async function onRelayedMessage(boardId: string, event: SlackMessageEvent): Promise<void> {
    if (ignoreReason(event, undefined, { acceptBot: await isPersonReplyThroughApp(event) })) return
    try {
      if (isThreadReply(event)) {
        const request = findRequestBySlackThread(event.channel, event.thread_ts as string)
        if (request?.boardId === boardId) await handleReply(event)
        return
      }
      await intake(event, boardId, 'dm')
    } catch (error) {
      console.error('relayed slack message failed', errorText(error))
    }
  }

  async function currentThread(request: Request): Promise<Request> {
    if (request.slack) return request
    await pending.wait(request.id)
    return getRequest(request.id) ?? request
  }

  function mentionCandidates(): { people: MentionCandidate[]; directory: MentionCandidate[] } {
    const members = slackDirectory()?.knownMembers() ?? []
    const realNames = new Map(members.map((member) => [member.slackUserId, member.realName]))
    const people = listPeople().map((person) => {
      const realName = person.slackUserId ? realNames.get(person.slackUserId) : undefined
      return { name: person.name, slackUserId: person.slackUserId, otherNames: realName ? [realName] : [] }
    })
    const directory = members.map((member) => ({
      name: member.name,
      slackUserId: member.slackUserId,
      otherNames: member.realName ? [member.realName] : [],
    }))
    return { people, directory }
  }

  async function mirrorComment(event: RequestEvent, forced?: { withAttachments: boolean }): Promise<void> {
    const { activity } = event
    if (activity?.kind !== 'message' || activity.slackTs) return
    if (!forced && !MIRRORED_ORIGINS.has(activity.origin)) return
    const request = await currentThread(event.request)
    if (!request.slack) return
    const slack = request.slack
    const actor = activity.actorId ? getPerson(activity.actorId) : undefined
    const rawText = typeof activity.data.text === 'string' ? activity.data.text : ''
    const attachments =
      forced?.withAttachments !== false && Array.isArray(activity.data.attachments)
        ? (activity.data.attachments as { name?: string; url?: string }[])
        : []
    const links = attachments
      .filter((item) => item.url)
      .map((item) => messages.attachmentLine(item.name ?? 'file', item.url as string))
    const candidates = mentionCandidates()
    const mention = (value: string) => convertMentions(value, candidates.people, candidates.directory)
    const text = [mention(escapeSlackText(rawText)), ...links]
      .filter((part) => part.trim().length > 0)
      .join('\n')
    if (text.length === 0) return
    const markdown =
      activity.voice === 'agent'
        ? [
            mention(rawText),
            ...attachments
              .filter((item) => item.url)
              .map((item) => `[${(item.name ?? 'file').replace(/[[\]]/g, '')}](${item.url})`),
          ]
            .filter((part) => part.trim().length > 0)
            .join('\n')
        : undefined
    const asBot =
      activity.voice === 'agent' || isDirectMessageChannel(slack.channel) || !actor?.slackUserToken
    const agent = activity.voice === 'agent' ? getBoard(request.boardId)?.settings.agent : undefined
    const boardToken = boardBotToken(request.boardId)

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
          ...(markdown && markdown.length <= SLACK_MARKDOWN_LIMIT ? { markdown } : {}),
          ...(boardToken ? { token: boardToken } : {}),
          username: activity.voice === 'agent' ? agent?.slackUsername : actor?.name,
          iconUrl: activity.voice === 'agent' ? agent?.slackIconUrl : actor?.avatarUrl,
        })
      }
      if (ts) setActivitySlackTs(activity.id, ts)
    })()
    pending.track(request.id, work)
    await work
  }

  async function mirrorClosed(event: RequestEvent): Promise<void> {
    const request = await currentThread(event.request)
    if (!request.slack) return
    if (getBoard(request.boardId)?.settings.rules?.closeNoticeInThread === false) return
    if (!postsSlackNotices(request.boardId)) return
    const actor = event.actorId ? getPerson(event.actorId) : undefined
    await api.postMessage({
      channel: request.slack.channel,
      threadTs: request.slack.threadTs,
      text: messages.requestClosed(request.resolution, actor?.name),
      ...senderFor(request.boardId),
    })
  }

  async function copyImagesToThread(
    request: Request,
    images: Attachment[],
    channel: string,
    threadTs: string,
  ): Promise<Attachment[]> {
    const token = boardBotToken(request.boardId)
    const files: { name: string; data: Uint8Array }[] = []
    for (const image of images) {
      const data = await api
        .downloadFile(image.url, MAX_FORWARDED_FILE_BYTES, token)
        .catch((error) => console.error('could not download a request image', errorText(error)))
      if (data) files.push({ name: image.name, data })
    }
    if (files.length === 0) return []
    return api
      .uploadFiles({
        channel,
        threadTs,
        comment: messages.card.imagesInThread,
        files,
        ...(token ? { token } : {}),
      })
      .catch((error) => {
        console.error('could not copy the request images to the thread', errorText(error))
        return []
      })
  }

  async function postCard(created: Request): Promise<void> {
    if (created.slack) return
    const board = getBoard(created.boardId)
    const channel = board?.settings.inputs.slackChannelId
    if (!board || !channel) return
    const card = (images: Attachment[]) =>
      requestCard(
        {
          request: created,
          board,
          messages: messages.card,
          baseUrl,
          people: listPeople(),
          personById: getPerson,
        },
        { images },
      )
    const sender = senderFor(board.id)
    const plain = card([])
    const threadTs = await api.postMessage({ channel, text: plain.text, blocks: plain.blocks, ...sender })
    if (!threadTs) return
    const bound = bindSlackThread(created.id, { channel, threadTs, source: 'board' })
    const images = cardImages(created)
    if (!bound || images.length === 0) return
    const shared = (await copyImagesToThread(bound, images, channel, threadTs)).filter(
      (file) => cardImages({ ...created, attachments: [file] }).length > 0,
    )
    if (shared.length === 0) return
    const full = card(shared)
    void showImagesInCard({ channel, ts: threadTs, text: full.text, blocks: full.blocks, ...sender })
  }

  async function showImagesInCard(update: PostInput & { ts: string }): Promise<void> {
    if (!api.updateMessage) return
    let failure = ''
    for (const wait of deps.cardImageWaits ?? CARD_IMAGE_WAITS) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      try {
        await api.updateMessage(update)
        return
      } catch (error) {
        failure = errorText(error)
      }
    }
    console.error('could not show the request images in the card', failure)
  }

  async function announceCreated(event: RequestEvent): Promise<void> {
    if (event.request.slack || !postsSlackNotices(event.request.boardId)) return
    const work = postCard(event.request).catch((error) =>
      console.error('could not post the request card in the board channel', errorText(error)),
    )
    pending.track(event.request.id, work)
    await work
  }

  async function onRequestEvent(event: RequestEvent): Promise<void> {
    if (event.name === 'request.created') await announceCreated(event)
    else if (event.name === 'request.commented') await mirrorComment(event)
    else if (event.name === 'request.closed') await mirrorClosed(event)
  }

  function writeCardOf(proposal: WriteProposal) {
    const request = getRequest(proposal.requestId)
    const board = request ? getBoard(request.boardId) : undefined
    if (!request || !board) return undefined
    const card = writeCard({
      proposal,
      system: board.settings.writes?.name ?? board.name,
      baseUrl,
      timeZone: board.settings.rules.timeZone ?? 'UTC',
      messages: messages.writes,
    })
    return { request, card, token: senderFor(board.id).token, sender: senderFor(board.id) }
  }

  const notifier: Notifier = {
    async showWriteProposal(proposal) {
      const built = writeCardOf(proposal)
      const slack = built?.request.slack
      if (!built || !slack) return undefined
      await pending.wait(built.request.id)
      const ts = await api.postMessage({
        channel: slack.channel,
        threadTs: slack.threadTs,
        text: built.card.text,
        blocks: built.card.blocks,
        ...built.sender,
      })
      return ts ? { channel: slack.channel, ts } : undefined
    },
    async refreshWriteProposal(proposal) {
      const built = writeCardOf(proposal)
      if (!built || !proposal.card || !api.updateMessage) return
      await api.updateMessage({
        channel: proposal.card.channel,
        ts: proposal.card.ts,
        text: built.card.text,
        blocks: built.card.blocks,
        ...(built.token ? { token: built.token } : {}),
      })
    },
    async sendDirectMessage(personId, text) {
      const person = getPerson(personId)
      if (!person?.slackUserId) return
      const channel = await api.openDirectMessage(person.slackUserId)
      if (channel) await api.postMessage({ channel, text })
    },
    async sendApproval(personId, notice) {
      const person = getPerson(personId)
      if (!person?.slackUserId) return false
      const request = getRequest(notice.requestId)
      const thread =
        request && getBoard(request.boardId)?.settings.rules?.approvalsInThread === true
          ? request.slack
          : undefined
      if (request && thread) {
        await pending.wait(request.id)
        const card = approvalCard({
          notice,
          baseUrl,
          messages: messages.approval,
          approverSlackId: person.slackUserId,
        })
        const ts = await api.postMessage({
          channel: thread.channel,
          threadTs: thread.threadTs,
          text: card.text,
          blocks: card.blocks,
          ...senderFor(request.boardId),
        })
        return Boolean(ts)
      }
      const channel = await api.openDirectMessage(person.slackUserId)
      if (!channel) return false
      const card = approvalCard({ notice, baseUrl, messages: messages.approval })
      const ts = await api.postMessage({ channel, text: card.text, blocks: card.blocks })
      return Boolean(ts)
    },
    async sendNudge(personId, text, items) {
      const person = getPerson(personId)
      if (!person?.slackUserId) return
      const channel = await api.openDirectMessage(person.slackUserId)
      if (channel) await api.postMessage({ channel, text, blocks: nudgeBlocks(text, items) })
    },
    async postToRequestThread(requestId, text) {
      const request = getRequest(requestId)
      if (!request?.slack) return
      await api.postMessage({
        channel: request.slack.channel,
        threadTs: request.slack.threadTs,
        text,
        ...senderFor(request.boardId),
      })
    },
    async postToChannel({ channel, text, threadTs, boardId }) {
      const ts = await api.postMessage({ channel, text, threadTs, ...(boardId ? senderFor(boardId) : {}) })
      if (!ts) throw new Error('slack did not return a message timestamp')
      return ts
    },
    async threadLink(requestId) {
      const request = getRequest(requestId)
      if (!request?.slack) return undefined
      return api.permalink(request.slack.channel, request.slack.threadTs).catch(() => undefined)
    },
    async uploadToRequestThread(requestId, files) {
      const request = getRequest(requestId)
      if (!request?.slack || files.length === 0) return []
      await pending.wait(requestId)
      const token = senderFor(request.boardId).token
      return api.uploadFiles({
        channel: request.slack.channel,
        threadTs: request.slack.threadTs,
        files,
        ...(token ? { token } : {}),
      })
    },
  }

  return { onMessage, onRelayedMessage, onRequestEvent, notifier, ensurePerson, plainText }
}
