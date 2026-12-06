import type { Attachment, RequestEvent } from '../domain/types.js'

export const MAX_AGENT_FILES = 10
export const MAX_AGENT_FILE_BYTES = 25 * 1024 * 1024
export const MAX_AGENT_TOTAL_BYTES = 30 * 1024 * 1024

const DOWNLOAD_TIMEOUT_MS = 60_000

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const TYPES_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  csv: 'text/csv',
  txt: 'text/plain',
  json: 'application/json',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
}

export type InputPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail: 'auto' }
  | { type: 'input_file'; filename: string; file_data: string }
  | { type: 'input_file'; filename: string; file_url: string }

export type FileDownloader = (url: string, maxBytes: number) => Promise<Uint8Array | undefined>

export interface PreparedAttachments {
  parts: InputPart[]
  notes: string[]
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function eventAttachments(event: RequestEvent): Attachment[] {
  if (event.name === 'request.created') return event.request.attachments ?? []
  if (event.name !== 'request.commented') return []
  const raw = event.activity?.data.attachments
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): Attachment[] => {
    if (!item || typeof item !== 'object') return []
    const fields = item as Record<string, unknown>
    const url = textOf(fields.url)
    if (!url) return []
    const mimetype = textOf(fields.mimetype)
    return [
      {
        name: textOf(fields.name) ?? 'file',
        url,
        ...(mimetype ? { mimetype } : {}),
        ...(typeof fields.size === 'number' ? { size: fields.size } : {}),
      },
    ]
  })
}

export function mediaType(attachment: Attachment): string {
  const declared = attachment.mimetype?.split(';')[0]?.trim().toLowerCase()
  if (declared && declared !== 'application/octet-stream') return declared
  const extension = attachment.name.split('.').pop()?.toLowerCase() ?? ''
  return TYPES_BY_EXTENSION[extension] ?? declared ?? 'application/octet-stream'
}

export function isSlackFileUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'files.slack.com'
  } catch {
    return false
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

function dataUrl(type: string, data: Uint8Array): string {
  return `data:${type};base64,${Buffer.from(data).toString('base64')}`
}

function inlinePart(attachment: Attachment, type: string, data: Uint8Array): InputPart {
  if (IMAGE_TYPES.has(type)) return { type: 'input_image', image_url: dataUrl(type, data), detail: 'auto' }
  return { type: 'input_file', filename: attachment.name, file_data: dataUrl(type, data) }
}

function linkedPart(attachment: Attachment, type: string): InputPart {
  if (IMAGE_TYPES.has(type)) return { type: 'input_image', image_url: attachment.url, detail: 'auto' }
  return { type: 'input_file', filename: attachment.name, file_url: attachment.url }
}

export async function prepareAttachments(
  attachments: Attachment[],
  download: FileDownloader,
): Promise<PreparedAttachments> {
  const parts: InputPart[] = []
  const notes: string[] = []
  let used = 0
  for (const attachment of attachments.slice(0, MAX_AGENT_FILES)) {
    const type = mediaType(attachment)
    const label = `${attachment.name} (${type})`
    if (!isSlackFileUrl(attachment.url)) {
      if (isHttpsUrl(attachment.url)) parts.push(linkedPart(attachment, type))
      else notes.push(`${label}: it has no address you can open.`)
      continue
    }
    const room = Math.min(MAX_AGENT_FILE_BYTES, MAX_AGENT_TOTAL_BYTES - used)
    if (attachment.size !== undefined && attachment.size > room) {
      notes.push(
        `${label}: ${megabytes(attachment.size)} is more than can be sent to you. Ask for a smaller copy.`,
      )
      continue
    }
    const data = await download(attachment.url, room).catch(() => undefined)
    if (!data) {
      notes.push(`${label}: it could not be downloaded from Slack, or it is too large.`)
      continue
    }
    used += data.byteLength
    parts.push(inlinePart(attachment, type, data))
  }
  const left = attachments.length - MAX_AGENT_FILES
  if (left > 0)
    notes.push(`${left} more attachments were not sent; at most ${MAX_AGENT_FILES} go in one message.`)
  return { parts, notes }
}

export function slackFileDownloader(
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
): FileDownloader {
  return async (url, maxBytes) => {
    if (!token || !isSlackFileUrl(url)) return undefined
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok) return undefined
    if ((response.headers.get('content-type') ?? '').startsWith('text/html') && !/\.html?$/i.test(url))
      return undefined
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > maxBytes) return undefined
    const data = new Uint8Array(await response.arrayBuffer())
    return data.byteLength > maxBytes ? undefined : data
  }
}
