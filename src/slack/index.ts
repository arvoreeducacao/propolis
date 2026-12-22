import { App } from '@slack/bolt'
import { stopAgentResponse } from '../agents/progress.js'
import type { Config } from '../config.js'
import { type DecisionResult, decideApproval } from '../domain/approvals.js'
import { getBoard } from '../domain/boards.js'
import { onRequestEvent } from '../domain/events.js'
import { findPersonBySlackId, getPerson } from '../domain/people.js'
import { setNotifier } from '../notify.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import { passFromNudge, resolveFromNudge } from '../rules/rotation.js'
import { clickWrites, type WriteClickResult, type WriteDecision } from '../writes/flow.js'
import { createBoltApi, type SlackApi } from './api.js'
import {
  APPROVE_ACTION,
  approvalCard,
  DECLINE_ACTION,
  decisionTime,
  parseApprovalButtonValue,
} from './approval-card.js'
import { type HostedBoardApp, hostedBoardApps } from './board-app.js'
import { createDirectory, setSlackDirectory } from './directory.js'
import { createSlackFileStore, setSlackFileStore } from './files.js'
import {
  createHandlers,
  createPendingWork,
  OPEN_REQUEST_ACTION,
  PASS_ACTION,
  type PendingWork,
  RESOLVE_ACTION,
} from './handlers.js'
import { type Messages, messagesFor } from './messages.js'
import { createSlackReactions, setSlackReactions } from './reactions.js'
import { setRelayedMessageHandler } from './relay.js'
import {
  BOARD_ACTION,
  createShortcuts,
  GLOBAL_SHORTCUT,
  MESSAGE_SHORTCUT,
  MODAL_CALLBACK,
  SLASH_COMMAND,
  type SubmittedView,
} from './shortcuts.js'
import type { SlackMessageEvent } from './text.js'
import { CANCEL_WRITES_ACTION, CONFIRM_WRITES_ACTION } from './write-card.js'

export type SlackApp = Pick<App, 'client' | 'event' | 'shortcut' | 'command' | 'action' | 'view' | 'start'>

export type SlackAppFactory = (options: { token: string; appToken: string }) => SlackApp

const PROFILE_SWEEP_MS = 24 * 60 * 60_000

const socketModeApp: SlackAppFactory = ({ token, appToken }) => new App({ token, appToken, socketMode: true })

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function logShortcutError(error: unknown): void {
  console.error('slack shortcut failed', errorText(error))
}

interface ActionContext {
  baseUrl: string
  messages: Messages
}

function decisionReply(outcome: DecisionResult, messages: Messages): string {
  if (outcome.result === 'already_decided') return messages.approval.alreadyDecided
  if (outcome.result === 'closed') return messages.approval.closed(outcome.requestId)
  if (outcome.result === 'not_allowed') {
    const approver = getPerson(outcome.approval.approverId)
    return messages.approval.onlyApprover(approver?.name ?? outcome.approval.approverId)
  }
  return messages.approval.notFound
}

function registerApprovalActions(app: SlackApp, context: ActionContext): void {
  const decisions = [
    [APPROVE_ACTION, 'approved'],
    [DECLINE_ACTION, 'declined'],
  ] as const
  for (const [actionId, decision] of decisions) {
    app.action(actionId, async ({ ack, body, action, respond }) => {
      await ack()
      const value = parseApprovalButtonValue((action as { value?: string }).value)
      if (!value) return
      try {
        const outcome = decideApproval({
          requestId: value.requestId,
          approvalId: value.approvalId,
          actorId: findPersonBySlackId(body.user.id)?.id,
          decision,
        })
        if (outcome.result === 'decided') {
          const timeZone = getBoard(outcome.request.boardId)?.settings.rules.timeZone ?? 'UTC'
          const card = approvalCard({
            notice: outcome.approval,
            baseUrl: context.baseUrl,
            messages: context.messages.approval,
            ...(value.inThread ? { approverSlackId: body.user.id } : {}),
            decided: { decision, time: decisionTime(new Date(outcome.activity.at), timeZone) },
          })
          await respond({ replace_original: true, text: card.text, blocks: card.blocks as never })
          return
        }
        await respond({
          response_type: 'ephemeral',
          replace_original: false,
          text: decisionReply(outcome, context.messages),
        })
      } catch (error) {
        console.error('could not answer the approval click', errorText(error))
      }
    })
  }
}

function writeClickReply(result: WriteClickResult, messages: Messages): string | undefined {
  const text = messages.writes
  if (result === 'only_requester') return text.onlyRequester
  if (result === 'only_requester_or_operator') return text.onlyRequesterOrOperator
  if (result === 'not_pending' || result === 'not_found') return text.notPending
  if (result === 'no_email') return text.noEmail
  if (result === 'writes_off') return text.writesOff
  return undefined
}

function registerWriteActions(app: SlackApp, context: ActionContext): void {
  const api = createBoltApi(app.client)
  const decisions: [string, WriteDecision][] = [
    [CONFIRM_WRITES_ACTION, 'confirm'],
    [CANCEL_WRITES_ACTION, 'cancel'],
  ]
  for (const [actionId, decision] of decisions) {
    app.action(actionId, async ({ ack, body, action, respond }) => {
      await ack()
      const proposalId = (action as { value?: string }).value
      if (!proposalId) return
      try {
        const result = await clickWrites(
          { proposalId, slackUserId: body.user.id, decision },
          { emailOf: async (slackUserId) => (await api.fetchProfile(slackUserId))?.email },
        )
        const reply = writeClickReply(result, context.messages)
        if (reply) await respond({ response_type: 'ephemeral', replace_original: false, text: reply })
      } catch (error) {
        console.error('could not answer the write click', errorText(error))
      }
    })
  }
}

function registerRequestActions(app: SlackApp, context: ActionContext): void {
  app.action(OPEN_REQUEST_ACTION, async ({ ack }) => {
    await ack()
  })
  for (const actionId of [RESOLVE_ACTION, PASS_ACTION]) {
    app.action(actionId, async ({ ack, body, action, respond }) => {
      await ack()
      const requestId = (action as { value?: string }).value
      const actorId = findPersonBySlackId(body.user.id)?.id
      if (!requestId || !actorId) return
      const text = ruleMessages()
      if (actionId === RESOLVE_ACTION) {
        const result = resolveFromNudge(requestId, actorId)
        await respond({
          response_type: 'ephemeral',
          replace_original: false,
          text: text.actionResult(result, requestId),
        })
        return
      }
      const passed = passFromNudge(requestId, actorId)
      const owner = passed.ownerId ? getPerson(passed.ownerId)?.name : undefined
      await respond({
        response_type: 'ephemeral',
        replace_original: false,
        text: text.actionResult(passed.result, requestId, owner),
      })
    })
  }
  registerApprovalActions(app, context)
  registerWriteActions(app, context)
}

interface SharedContext {
  baseUrl: string
  messages: Messages
  pending: PendingWork
  createApp: SlackAppFactory
}

interface AgentSessionStoppedEvent {
  channel?: string
  thread_ts?: string
  user?: string
}

function registerAgentStop(app: SlackApp, api: SlackApi): void {
  app.event('agent_session_stopped', async ({ event }) => {
    const stopped = event as unknown as AgentSessionStoppedEvent
    if (!stopped.channel || !stopped.thread_ts) return
    const person = stopped.user ? await api.fetchProfile(stopped.user).catch(() => undefined) : undefined
    await stopAgentResponse({
      channel: stopped.channel,
      threadTs: stopped.thread_ts,
      stoppedBy: person?.name,
    }).catch((error) => console.error('could not stop the agent', error))
  })
}

async function connectBoardApp(hosted: HostedBoardApp, shared: SharedContext): Promise<void> {
  const app = shared.createApp({ token: hosted.botToken, appToken: hosted.appToken })
  const identity = await app.client.auth.test()
  const handlers = createHandlers({
    api: createBoltApi(app.client),
    baseUrl: shared.baseUrl,
    botUserId: identity.user_id,
    messages: shared.messages,
    pending: shared.pending,
    board: hosted.boardId,
  })
  app.event('message', async ({ event }) => {
    await handlers.onMessage(event as unknown as SlackMessageEvent)
  })
  registerRequestActions(app, { baseUrl: shared.baseUrl, messages: shared.messages })
  registerAgentStop(app, createBoltApi(app.client))
  await app.start()
  console.log(`slack connected in socket mode for board ${hosted.boardId}`)
}

export async function startSlack(config: Config, createApp: SlackAppFactory = socketModeApp): Promise<void> {
  const { botToken, appToken } = config.slack
  if (!botToken || !appToken) {
    console.log('slack disabled: SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required')
    return
  }
  const app = createApp({ token: botToken, appToken })
  const api = createBoltApi(app.client)
  const identity = await app.client.auth.test()
  const messages = messagesFor(process.env.LOCALE)
  const pending = createPendingWork()
  const hostedBoards = new Set<string>()
  const handlers = createHandlers({
    api,
    baseUrl: config.baseUrl,
    botUserId: identity.user_id,
    messages,
    pending,
    hostedBoards,
  })
  const shortcuts = createShortcuts({
    api,
    baseUrl: config.baseUrl,
    messages,
    ensurePerson: handlers.ensurePerson,
    plainText: handlers.plainText,
  })
  app.event('message', async ({ event }) => {
    await handlers.onMessage(event as unknown as SlackMessageEvent)
  })
  registerAgentStop(app, api)
  app.shortcut(GLOBAL_SHORTCUT, async ({ ack, shortcut }) => {
    await ack()
    await shortcuts.openGlobal({ triggerId: shortcut.trigger_id }).catch(logShortcutError)
  })
  app.command(SLASH_COMMAND, async ({ ack, command }) => {
    await ack()
    await shortcuts
      .openGlobal({ triggerId: command.trigger_id, channel: command.channel_id, text: command.text })
      .catch(logShortcutError)
  })
  app.shortcut(MESSAGE_SHORTCUT, async ({ ack, shortcut }) => {
    await ack()
    if (shortcut.type !== 'message_action') return
    const message = shortcut.message as {
      ts: string
      thread_ts?: string
      text?: string
      user?: string
      bot_id?: string
    }
    await shortcuts
      .openFromMessage({
        triggerId: shortcut.trigger_id,
        message: {
          channel: shortcut.channel.id,
          ts: message.ts,
          threadTs: message.thread_ts,
          text: message.text,
          user: message.user,
          botId: message.bot_id,
        },
      })
      .catch(logShortcutError)
  })
  app.action(BOARD_ACTION, async ({ ack, body, action }) => {
    await ack()
    if (body.type !== 'block_actions' || !body.view || action.type !== 'static_select') return
    const boardId = action.selected_option?.value
    if (!boardId) return
    await shortcuts
      .changeBoard({ viewId: body.view.id, hash: body.view.hash, view: body.view as SubmittedView, boardId })
      .catch(logShortcutError)
  })
  app.view(MODAL_CALLBACK, async ({ ack, body, view }) => {
    const result = await shortcuts
      .submit({ userId: body.user.id, view: view as SubmittedView })
      .catch((error) => {
        logShortcutError(error)
        return undefined
      })
    if (result?.errors) {
      await ack({ response_action: 'errors', errors: result.errors })
      return
    }
    await ack()
    await result?.after?.()
  })
  registerRequestActions(app, { baseUrl: config.baseUrl, messages })
  setRelayedMessageHandler(handlers.onRelayedMessage)
  onRequestEvent(handlers.onRequestEvent)
  setNotifier(handlers.notifier)
  const directory = createDirectory(api)
  setSlackDirectory(directory)
  directory.knownMembers()
  setSlackFileStore(createSlackFileStore(api))
  setSlackReactions(createSlackReactions(api))
  const shared: SharedContext = { baseUrl: config.baseUrl, messages, pending, createApp }
  for (const hosted of hostedBoardApps()) {
    try {
      await connectBoardApp(hosted, shared)
      hostedBoards.add(hosted.boardId)
    } catch (error) {
      console.error(`slack app of board ${hosted.boardId} failed to connect`, errorText(error))
    }
  }
  await app.start()
  console.log('slack connected in socket mode')
  const sweep = () =>
    directory
      .sweep()
      .then((count) => console.log(`slack profiles resolved: ${count}`))
      .catch((error: unknown) => console.error('slack profile sweep failed', errorText(error)))
  void sweep()
  setInterval(sweep, PROFILE_SWEEP_MS).unref()
}
