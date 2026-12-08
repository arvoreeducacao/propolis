import type { Attachment, RequestEvent, UnreadableFile } from '../domain/types.js'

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

export interface DownloadFailure {
  failure: 'too_large' | 'failed' | 'no_access'
  detail?: string
}

export type FileDownloader = (
  url: string,
  maxBytes: number,
) => Promise<Uint8Array | DownloadFailure | undefined>

export interface PreparedAttachments {
  parts: InputPart[]
  notes: string[]
  sent: Attachment[]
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

export function eventUnreadableFiles(event: RequestEvent): UnreadableFile[] {
  if (event.name !== 'request.commented') return []
  const raw = event.activity?.data.unreadableFiles
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): UnreadableFile[] => {
    if (!item || typeof item !== 'object') return []
    const fields = item as Record<string, unknown>
    const mimetype = textOf(fields.mimetype)
    return [
      {
        name: textOf(fields.name) ?? 'file',
        reason: textOf(fields.reason) ?? 'Slack did not give the file to the board.',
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

export function fileDetail(file: { name: string; mimetype?: string; size?: number }): string {
  const type = mediaType({ name: file.name, url: '', ...(file.mimetype ? { mimetype: file.mimetype } : {}) })
  return file.size !== undefined ? `${type}, ${megabytes(file.size)}` : type
}

export function unreadableNote(file: UnreadableFile): string {
  return `${file.name} (${fileDetail(file)}): ${file.reason}`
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

function downloadFailureNote(
  failure: DownloadFailure | undefined,
  attachment: Attachment,
  room: number,
): string {
  const size = attachment.size !== undefined ? ` Size: ${megabytes(attachment.size)}.` : ''
  if (failure?.failure === 'too_large') {
    return `it is larger than the ${megabytes(room)} that can be sent to you.${size} Ask for a smaller copy.`
  }
  if (failure?.failure === 'no_access') {
    return `Propolis has no Slack access to read it${failure.detail ? ` (${failure.detail})` : ''}.${size}`
  }
  const detail = failure?.detail ? ` (${failure.detail})` : ''
  return `it could not be downloaded from Slack${detail}.${size}`
}

export async function prepareAttachments(
  attachments: Attachment[],
  download: FileDownloader,
): Promise<PreparedAttachments> {
  const parts: InputPart[] = []
  const notes: string[] = []
  const sent: Attachment[] = []
  let used = 0
  for (const attachment of attachments.slice(0, MAX_AGENT_FILES)) {
    const type = mediaType(attachment)
    const label = `${attachment.name} (${type})`
    if (!isSlackFileUrl(attachment.url)) {
      if (isHttpsUrl(attachment.url)) {
        parts.push(linkedPart(attachment, type))
        sent.push(attachment)
      } else notes.push(`${label}: it has no address you can open.`)
      continue
    }
    const room = Math.min(MAX_AGENT_FILE_BYTES, MAX_AGENT_TOTAL_BYTES - used)
    if (attachment.size !== undefined && attachment.size > room) {
      notes.push(
        `${label}: ${megabytes(attachment.size)} is more than can be sent to you. Ask for a smaller copy.`,
      )
      continue
    }
    const data = await download(attachment.url, room).catch(
      (): DownloadFailure => ({ failure: 'failed', detail: 'the download raised an error' }),
    )
    if (!data || 'failure' in data) {
      notes.push(`${label}: ${downloadFailureNote(data, attachment, room)}`)
      continue
    }
    used += data.byteLength
    parts.push(inlinePart(attachment, type, data))
    sent.push(attachment)
  }
  const left = attachments.length - MAX_AGENT_FILES
  if (left > 0)
    notes.push(`${left} more attachments were not sent; at most ${MAX_AGENT_FILES} go in one message.`)
  return { parts, notes, sent }
}

type DownloadAttempt = { data: Uint8Array } | { tooLarge: true } | { failed: string }

export interface DownloadRetry {
  waits: number[]
  sleep: (ms: number) => Promise<void>
}

const DEFAULT_RETRY: DownloadRetry = {
  waits: [2_000, 5_000, 10_000],
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

async function attemptDownload(
  url: string,
  token: string,
  maxBytes: number,
  fetchImpl: typeof fetch,
): Promise<DownloadAttempt> {
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  }).catch((error: unknown) => (error instanceof Error ? error.name : 'fetch_error'))
  if (typeof response === 'string') return { failed: response }
  if (!response.ok) return { failed: `status ${response.status}` }
  if ((response.headers.get('content-type') ?? '').startsWith('text/html') && !/\.html?$/i.test(url))
    return { failed: 'html page' }
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > maxBytes) return { tooLarge: true }
  const data = new Uint8Array(await response.arrayBuffer())
  return data.byteLength > maxBytes ? { tooLarge: true } : { data }
}

export function slackFileDownloader(
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
  retry: DownloadRetry = DEFAULT_RETRY,
): FileDownloader {
  return async (url, maxBytes) => {
    if (!token) return { failure: 'no_access', detail: 'no Slack token for this board' }
    if (!isSlackFileUrl(url)) return { failure: 'no_access', detail: 'not a Slack file address' }
    let reason = ''
    for (let attempt = 0; attempt <= retry.waits.length; attempt++) {
      if (attempt > 0) await retry.sleep(retry.waits[attempt - 1] ?? 0)
      const result = await attemptDownload(url, token, maxBytes, fetchImpl)
      if ('data' in result) return result.data
      if ('tooLarge' in result) return { failure: 'too_large' }
      reason = result.failed
    }
    console.warn(`slack file download failed after ${retry.waits.length + 1} attempts: ${reason}`)
    return { failure: 'failed', detail: reason }
  }
}
