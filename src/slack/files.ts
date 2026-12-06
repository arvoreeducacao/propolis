import type { Attachment } from '../domain/types.js'
import type { SlackApi } from './api.js'
import { boardBotToken } from './board-app.js'

export interface UploadedImage {
  name: string
  data: Uint8Array
}

export interface SlackFileStore {
  upload(boardId: string, files: UploadedImage[]): Promise<Attachment[]>
  download(boardId: string, url: string, maxBytes: number): Promise<Uint8Array | undefined>
}

export function createSlackFileStore(api: SlackApi): SlackFileStore {
  return {
    async upload(boardId, files) {
      if (files.length === 0) return []
      const token = boardBotToken(boardId)
      const uploaded = await api.uploadFiles({ files, ...(token ? { token } : {}) })
      return uploaded.map((file) => ({
        name: file.name,
        url: file.url,
        ...(file.mimetype ? { mimetype: file.mimetype } : {}),
        ...(file.size !== undefined ? { size: file.size } : {}),
      }))
    },
    async download(boardId, url, maxBytes) {
      const token = boardBotToken(boardId)
      const data = await api.downloadFile(url, maxBytes, token).catch(() => undefined)
      if (data || !token) return data
      return api.downloadFile(url, maxBytes).catch(() => undefined)
    },
  }
}

let current: SlackFileStore | undefined

export function setSlackFileStore(next: SlackFileStore | undefined): void {
  current = next
}

export function slackFileStore(): SlackFileStore | undefined {
  return current
}
