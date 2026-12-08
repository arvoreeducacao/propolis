import { z } from 'zod'
import { addInternalNote, setActivityAttachments } from '../domain/requests.js'
import type { BoardAgent } from '../domain/types.js'
import { notifier } from '../notify.js'
import { agentHeaders, responsesUrl } from './dispatcher.js'
import { agentFetch } from './endpoint-guard.js'

export const MAX_OUTPUT_FILES = 10
export const MAX_OUTPUT_FILE_BYTES = 25 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 60_000

export interface FileCitation {
  fileId: string
  filename: string
}

const citationSchema = z.object({
  type: z.literal('container_file_citation'),
  file_id: z.string().min(1).max(200),
  filename: z.string().min(1).max(200),
})

const partSchema = z.object({ annotations: z.array(z.unknown()).optional() }).passthrough()

export function fileCitations(
  output: { type: string; content?: unknown[] }[] | null | undefined,
): FileCitation[] {
  const seen = new Map<string, FileCitation>()
  for (const item of output ?? []) {
    if (item.type !== 'message') continue
    for (const part of item.content ?? []) {
      const parsed = partSchema.safeParse(part)
      if (!parsed.success) continue
      for (const annotation of parsed.data.annotations ?? []) {
        const citation = citationSchema.safeParse(annotation)
        if (!citation.success || seen.has(citation.data.file_id)) continue
        seen.set(citation.data.file_id, { fileId: citation.data.file_id, filename: citation.data.filename })
      }
    }
  }
  return [...seen.values()].slice(0, MAX_OUTPUT_FILES)
}

export function outputFileUrl(agent: BoardAgent, responseId: string, fileId: string): string {
  return `${responsesUrl(agent.endpoint)}/${encodeURIComponent(responseId)}/files/${encodeURIComponent(fileId)}/content`
}

async function downloadOutputFile(
  agent: BoardAgent,
  responseId: string,
  citation: FileCitation,
  fetchImpl: typeof fetch,
): Promise<Uint8Array | undefined> {
  try {
    const { 'content-type': _ignored, ...headers } = agentHeaders(agent)
    const response = await fetchImpl(outputFileUrl(agent, responseId, citation.fileId), {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok) return undefined
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > MAX_OUTPUT_FILE_BYTES) return undefined
    const data = new Uint8Array(await response.arrayBuffer())
    return data.byteLength > MAX_OUTPUT_FILE_BYTES ? undefined : data
  } catch {
    return undefined
  }
}

export interface PublishInput {
  agent: BoardAgent
  responseId: string
  requestId: string
  activityId: number
  citations: FileCitation[]
  fetchImpl?: typeof fetch
}

export async function publishAgentFiles(input: PublishInput): Promise<number> {
  if (input.citations.length === 0) return 0
  const fetchImpl = input.fetchImpl ?? agentFetch
  const downloaded: { name: string; data: Uint8Array }[] = []
  const missing: string[] = []
  for (const citation of input.citations) {
    const data = await downloadOutputFile(input.agent, input.responseId, citation, fetchImpl)
    if (data) downloaded.push({ name: citation.filename, data })
    else missing.push(citation.filename)
  }
  const upload = notifier().uploadToRequestThread
  let uploaded: Awaited<ReturnType<NonNullable<typeof upload>>> = []
  if (downloaded.length > 0 && upload) {
    try {
      uploaded = await upload.call(notifier(), input.requestId, downloaded)
    } catch (error) {
      console.error('could not upload the agent files', error instanceof Error ? error.message : error)
    }
  }
  if (uploaded.length > 0) setActivityAttachments(input.activityId, uploaded)
  const sent = new Set(uploaded.map((file) => file.name))
  const notSent = [...missing, ...downloaded.map((file) => file.name).filter((name) => !sent.has(name))]
  if (notSent.length > 0) {
    addInternalNote(input.requestId, `The agent sent files that could not be attached: ${notSent.join(', ')}`)
  }
  return uploaded.length
}
