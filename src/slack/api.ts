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

export interface SlackChannel {
  id: string
  name: string
  isPrivate: boolean
  isMember: boolean
}

export interface SlackMember extends SlackProfile {
  slackUserId: string
}

export interface SlackApi {
  postMessage(input: PostInput): Promise<string | undefined>
  openDirectMessage(slackUserId: string): Promise<string | undefined>
  fetchProfile(slackUserId: string): Promise<SlackProfile | undefined>
  listChannels?(): Promise<SlackChannel[]>
  listMembers?(): Promise<SlackMember[]>
}

const PAGE_LIMIT = 20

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
      return response.user ? toProfile(response.user, slackUserId) : undefined
    },
    async listChannels() {
      const channels: SlackChannel[] = []
      let cursor: string | undefined
      for (let page = 0; page < PAGE_LIMIT; page += 1) {
        const response = await client.conversations.list({
          types: 'public_channel,private_channel',
          exclude_archived: true,
          limit: 1000,
          cursor,
        })
        for (const channel of response.channels ?? []) {
          if (!channel.id || !channel.name) continue
          channels.push({
            id: channel.id,
            name: channel.name,
            isPrivate: Boolean(channel.is_private),
            isMember: Boolean(channel.is_member),
          })
        }
        cursor = response.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
      return channels
    },
    async listMembers() {
      const members: SlackMember[] = []
      let cursor: string | undefined
      for (let page = 0; page < PAGE_LIMIT; page += 1) {
        const response = await client.users.list({ limit: 1000, cursor })
        for (const user of response.members ?? []) {
          if (!user.id || user.deleted || user.is_bot || user.is_app_user || user.id === 'USLACKBOT') continue
          members.push({ slackUserId: user.id, ...toProfile(user, user.id) })
        }
        cursor = response.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
      return members
    },
  }
}

interface SlackUserShape {
  name?: string
  real_name?: string
  profile?: {
    display_name?: string
    real_name?: string
    email?: string
    image_72?: string
    image_192?: string
  }
}

function toProfile(user: SlackUserShape, fallback: string): SlackProfile {
  const profile = user.profile
  return {
    name: firstText(profile?.display_name, profile?.real_name, user.real_name, user.name) ?? fallback,
    email: profile?.email,
    avatarUrl: firstText(profile?.image_192, profile?.image_72),
  }
}
