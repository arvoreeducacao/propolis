import type { App } from '@slack/bolt'
import type { SlackFile } from './text.js'

export interface PostInput {
  channel: string
  text: string
  threadTs?: string
  username?: string
  iconUrl?: string
  token?: string
  blocks?: Record<string, unknown>[]
  markdown?: string
}

export const SLACK_MARKDOWN_LIMIT = 12_000

export interface SlackProfile {
  name: string
  realName?: string
  email?: string
  avatarUrl?: string
  isBot?: boolean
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

export interface UploadInput {
  channel?: string
  threadTs?: string
  comment?: string
  token?: string
  files: { name: string; data: Uint8Array }[]
}

export interface UploadedFile {
  name: string
  url: string
  mimetype?: string
  size?: number
}

export interface SlackReaction {
  name: string
  users: string[]
}

export interface ThreadReactions {
  ts: string
  reactions: SlackReaction[]
}

export type SlackView = Record<string, unknown>

export interface SlackApi {
  postMessage(input: PostInput): Promise<string | undefined>
  openDirectMessage(slackUserId: string): Promise<string | undefined>
  fetchProfile(slackUserId: string): Promise<SlackProfile | undefined>
  listChannels?(): Promise<SlackChannel[]>
  listMembers?(): Promise<SlackMember[]>
  botUserId?(token?: string): Promise<string | undefined>
  threadReactions?(channel: string, threadTs: string, token?: string): Promise<ThreadReactions[]>
  setReaction?(input: {
    channel: string
    ts: string
    name: string
    on: boolean
    token?: string
  }): Promise<void>
  permalink(channel: string, ts: string): Promise<string | undefined>
  threadRoot?(channel: string, threadTs: string): Promise<string | undefined>
  downloadFile(url: string, maxBytes: number, token?: string): Promise<Uint8Array | undefined>
  fileInfo?(fileId: string, token?: string): Promise<SlackFile | undefined>
  uploadFiles(input: UploadInput): Promise<UploadedFile[]>
  updateMessage?(input: PostInput & { ts: string }): Promise<void>
  openView?(triggerId: string, view: SlackView): Promise<void>
  updateView?(viewId: string, view: SlackView, hash?: string): Promise<void>
}

function isSlackFileUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'files.slack.com'
  } catch {
    return false
  }
}

const PAGE_LIMIT = 20
const THREAD_PAGE_LIMIT = 5
const SLACKBOT_USER_ID = 'USLACKBOT'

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
        ...(input.markdown
          ? { markdown_text: input.markdown }
          : { text: input.text, ...(input.blocks ? { blocks: input.blocks as never } : {}) }),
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
    async botUserId(token) {
      const response = await client.auth.test(token ? { token } : {})
      return response.user_id
    },
    async threadReactions(channel, threadTs, token) {
      const found: ThreadReactions[] = []
      let cursor: string | undefined
      for (let page = 0; page < THREAD_PAGE_LIMIT; page += 1) {
        const response = await client.conversations.replies({
          ...(token ? { token } : {}),
          channel,
          ts: threadTs,
          limit: 200,
          cursor,
        })
        for (const message of response.messages ?? []) {
          const reactions = (message.reactions ?? []).flatMap((reaction) =>
            reaction.name ? [{ name: reaction.name, users: reaction.users ?? [] }] : [],
          )
          if (message.ts && reactions.length > 0) found.push({ ts: message.ts, reactions })
        }
        cursor = response.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
      return found
    },
    async setReaction({ channel, ts, name, on, token }) {
      const input = { ...(token ? { token } : {}), channel, timestamp: ts, name }
      if (on) await client.reactions.add(input)
      else await client.reactions.remove(input)
    },
    async permalink(channel, ts) {
      const response = await client.chat.getPermalink({ channel, message_ts: ts })
      return response.permalink
    },
    async threadRoot(channel, threadTs) {
      const response = await client.conversations.replies({
        channel,
        ts: threadTs,
        limit: 1,
        inclusive: true,
      })
      return response.messages?.[0]?.text
    },
    async downloadFile(url, maxBytes, token) {
      if (!isSlackFileUrl(url)) return undefined
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token ?? client.token ?? ''}` },
      })
      if (!response.ok) return undefined
      const length = Number(response.headers.get('content-length') ?? 0)
      if (length > maxBytes) return undefined
      const data = new Uint8Array(await response.arrayBuffer())
      return data.byteLength > maxBytes ? undefined : data
    },
    async fileInfo(fileId, token) {
      const response = await client.files.info({ ...(token ? { token } : {}), file: fileId })
      const file = response.file
      if (!file) return undefined
      return {
        ...(file.id ? { id: file.id } : {}),
        ...(file.name ? { name: file.name } : {}),
        ...(file.url_private ? { url_private: file.url_private } : {}),
        ...(file.mimetype ? { mimetype: file.mimetype } : {}),
        ...(file.size !== undefined ? { size: file.size } : {}),
        ...(file.mode ? { mode: file.mode } : {}),
        ...(file.filetype ? { filetype: file.filetype } : {}),
        ...(file.subject ? { subject: file.subject } : {}),
        ...(file.plain_text ? { plain_text: file.plain_text } : {}),
        ...(file.preview_plain_text ? { preview_plain_text: file.preview_plain_text } : {}),
        ...(file.from ? { from: file.from as SlackFile['from'] } : {}),
      }
    },
    async updateMessage(input) {
      await client.chat.update({
        ...(input.token ? { token: input.token } : {}),
        channel: input.channel,
        ts: input.ts,
        text: input.text,
        ...(input.blocks ? { blocks: input.blocks as never } : {}),
      })
    },
    async uploadFiles(input) {
      if (input.files.length === 0) return []
      const auth = input.token ? { token: input.token } : {}
      const response = await client.filesUploadV2({
        ...auth,
        ...(input.channel ? { channel_id: input.channel } : {}),
        ...(input.channel && input.threadTs ? { thread_ts: input.threadTs } : {}),
        ...(input.channel && input.comment ? { initial_comment: input.comment } : {}),
        file_uploads: input.files.map((file) => ({ file: Buffer.from(file.data), filename: file.name })),
      } as never)
      const ids = response.files.flatMap((group) => (group.files ?? []).map((file) => file.id))
      const uploaded: UploadedFile[] = []
      for (const id of ids) {
        if (!id) continue
        const info = await client.files.info({ ...auth, file: id }).catch(() => undefined)
        const file = info?.file
        if (!file?.url_private) continue
        uploaded.push({
          name: file.name ?? 'file',
          url: file.url_private,
          ...(file.mimetype ? { mimetype: file.mimetype } : {}),
          ...(file.size !== undefined ? { size: file.size } : {}),
        })
      }
      return uploaded
    },
    async fetchProfile(slackUserId) {
      const response = await client.users.info({ user: slackUserId })
      if (!response.user) return undefined
      const isBot = response.user.is_bot === true || slackUserId === SLACKBOT_USER_ID
      return { ...toProfile(response.user, slackUserId), ...(isBot ? { isBot } : {}) }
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
          if (!user.id || user.deleted || user.is_bot || user.is_app_user || user.id === SLACKBOT_USER_ID)
            continue
          members.push({ slackUserId: user.id, ...toProfile(user, user.id) })
        }
        cursor = response.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
      return members
    },
    async openView(triggerId, view) {
      await client.views.open({ trigger_id: triggerId, view: view as never })
    },
    async updateView(viewId, view, hash) {
      await client.views.update({ view_id: viewId, hash, view: view as never })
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
  const realName = firstText(profile?.real_name, user.real_name)
  return {
    name: firstText(profile?.display_name, realName, user.name) ?? fallback,
    ...(realName ? { realName } : {}),
    email: profile?.email,
    avatarUrl: firstText(profile?.image_192, profile?.image_72),
  }
}
