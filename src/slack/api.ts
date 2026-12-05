import type { App } from '@slack/bolt'

export interface PostInput {
  channel: string
  text: string
  threadTs?: string
  username?: string
  iconUrl?: string
  token?: string
}

export interface SlackProfile {
  name: string
  email?: string
  avatarUrl?: string
}

export interface SlackApi {
  postMessage(input: PostInput): Promise<string | undefined>
  openDirectMessage(slackUserId: string): Promise<string | undefined>
  fetchProfile(slackUserId: string): Promise<SlackProfile | undefined>
}

function firstText(...values: unknown[]): string | undefined {
  const found = values.find((value) => typeof value === 'string' && value.trim().length > 0)
  return typeof found === 'string' ? found.trim() : undefined
}

export function createBoltApi(client: App['client']): SlackApi {
  return {
    async postMessage(input) {
      const response = await client.chat.postMessage({
        ...(input.token ? { token: input.token } : {}),
        channel: input.channel,
        text: input.text,
        thread_ts: input.threadTs,
        username: input.username,
        icon_url: input.iconUrl,
        unfurl_links: false,
        unfurl_media: false,
      })
      return response.ts
    },
    async openDirectMessage(slackUserId) {
      const response = await client.conversations.open({ users: slackUserId })
      return response.channel?.id
    },
    async fetchProfile(slackUserId) {
      const response = await client.users.info({ user: slackUserId })
      const user = response.user
      if (!user) return undefined
      const profile = user.profile
      return {
        name: firstText(profile?.display_name, profile?.real_name, user.real_name, user.name) ?? slackUserId,
        email: profile?.email,
        avatarUrl: firstText(profile?.image_192, profile?.image_72),
      }
    },
  }
}
