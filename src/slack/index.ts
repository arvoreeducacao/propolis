import { App } from '@slack/bolt'
import type { Config } from '../config.js'
import { onRequestEvent } from '../domain/events.js'
import { setNotifier } from '../notify.js'
import { createBoltApi } from './api.js'
import { createDirectory, setSlackDirectory } from './directory.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'
import type { SlackMessageEvent } from './text.js'

export async function startSlack(config: Config): Promise<void> {
  const { botToken, appToken } = config.slack
  if (!botToken || !appToken) {
    console.log('slack disabled: SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required')
    return
  }
  const app = new App({ token: botToken, appToken, socketMode: true })
  const api = createBoltApi(app.client)
  const identity = await app.client.auth.test()
  const handlers = createHandlers({
    api,
    baseUrl: config.baseUrl,
    botUserId: identity.user_id,
    messages: messagesFor(process.env.LOCALE),
  })
  app.event('message', async ({ event }) => {
    await handlers.onMessage(event as unknown as SlackMessageEvent)
  })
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
