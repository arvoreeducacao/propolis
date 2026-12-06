import { App } from '@slack/bolt'
import type { Config } from '../config.js'
import { onRequestEvent } from '../domain/events.js'
import { findPersonBySlackId, getPerson } from '../domain/people.js'
import { setNotifier } from '../notify.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import { passFromNudge, resolveFromNudge } from '../rules/rotation.js'
import { createBoltApi } from './api.js'
import { createDirectory, setSlackDirectory } from './directory.js'
import { createHandlers, PASS_ACTION, RESOLVE_ACTION } from './handlers.js'
import { messagesFor } from './messages.js'
import { setRelayedMessageHandler } from './relay.js'
import {
  BOARD_ACTION,
  createShortcuts,
  GLOBAL_SHORTCUT,
  MESSAGE_SHORTCUT,
  MODAL_CALLBACK,
  type SubmittedView,
} from './shortcuts.js'
import type { SlackMessageEvent } from './text.js'

function logShortcutError(error: unknown): void {
  console.error('slack shortcut failed', error instanceof Error ? error.message : error)
}

export async function startSlack(config: Config): Promise<void> {
  const { botToken, appToken } = config.slack
  if (!botToken || !appToken) {
    console.log('slack disabled: SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required')
    return
  }
  const app = new App({ token: botToken, appToken, socketMode: true })
  const api = createBoltApi(app.client)
  const identity = await app.client.auth.test()
  const messages = messagesFor(process.env.LOCALE)
  const handlers = createHandlers({
    api,
    baseUrl: config.baseUrl,
    botUserId: identity.user_id,
    messages,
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
  app.shortcut(GLOBAL_SHORTCUT, async ({ ack, shortcut }) => {
    await ack()
    await shortcuts.openGlobal({ triggerId: shortcut.trigger_id }).catch(logShortcutError)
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
  setRelayedMessageHandler(handlers.onRelayedMessage)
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
  onRequestEvent(handlers.onRequestEvent)
  setNotifier(handlers.notifier)
  const directory = createDirectory(api)
  setSlackDirectory(directory)
  await app.start()
  console.log('slack connected in socket mode')
  directory
    .sweep()
    .then((count) => console.log(`slack profiles resolved: ${count}`))
    .catch((error: unknown) =>
      console.error('slack profile sweep failed', error instanceof Error ? error.message : error),
    )
}
