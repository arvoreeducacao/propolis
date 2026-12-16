import { z } from 'zod'
import type { Config } from '../config.js'
import { findRequestBySlackThread, insertActivity } from '../domain/requests.js'
import type { BoardAgent, Request } from '../domain/types.js'
import { messages as ruleMessages } from '../rules/i18n.js'
import { boardBotToken } from '../slack/board-app.js'
import { agentHeaders, markDeliveryCancelled, responsesUrl } from './dispatcher.js'
import { agentFetch } from './endpoint-guard.js'

export interface AgentProgressOptions {
  agentFetch?: typeof fetch
  slackFetch?: typeof fetch
  pollMs?: number
  keepAliveMs?: number
  maxMs?: number
  maxFailures?: number
  now?: () => number
}

interface Watch {
  requestId: string
  responseId: string
  agent: BoardAgent
  channel: string
  threadTs: string
  token?: string
  status: string
  sentAt: number
  startedAt: number
  failures: number
  timer?: ReturnType<typeof setTimeout>
  ended: boolean
}

const SLACK_TIMEOUT_MS = 10_000
const AGENT_TIMEOUT_MS = 10_000
const STATUS_LIMIT = 120
const RUNNING_STATUSES = new Set(['queued', 'in_progress'])

const progressSchema = z.object({
  id: z.string(),
  status: z.string(),
  output: z
    .array(
      z
        .object({
          type: z.string(),
          summary: z
            .array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())
            .optional(),
        })
        .passthrough(),
    )
    .nullish(),
})

type ProgressResponse = z.infer<typeof progressSchema>

const watches = new Map<string, Watch>()
let fallbackToken: string | undefined
let settings = defaults({})

function defaults(options: AgentProgressOptions) {
  return {
    agentFetch: options.agentFetch ?? agentFetch,
    slackFetch: options.slackFetch ?? fetch,
    pollMs: options.pollMs ?? 4_000,
    keepAliveMs: options.keepAliveMs ?? 60_000,
    maxMs: options.maxMs ?? 30 * 60_000,
    maxFailures: options.maxFailures ?? 5,
    now: options.now ?? Date.now,
  }
}

export function configureAgentProgress(
  config: Pick<Config, 'slack'>,
  options: AgentProgressOptions = {},
): void {
  fallbackToken = config.slack.botToken
  settings = defaults(options)
}

export function narrationStatus(text: string): string {
  const line = (text.split('\n').find((part) => part.trim()) ?? '').replace(/\s+/g, ' ').trim()
  const cut = line.length > STATUS_LIMIT ? line.slice(0, STATUS_LIMIT - 1) : line
  const bare = cut.replace(/[\s.:;,…]+$/, '')
  if (!bare) return ''
  const sentenceCase = /^\p{Lu}\p{Ll}/u.test(bare)
  return `${sentenceCase ? bare.charAt(0).toLowerCase() + bare.slice(1) : bare}…`
}

function progressLine(response: ProgressResponse): string | undefined {
  const texts = (response.output ?? [])
    .filter((item) => item.type === 'reasoning')
    .flatMap((item) => item.summary ?? [])
    .flatMap((part) => (part.type === 'summary_text' && part.text ? [part.text] : []))
  return texts.at(-1)
}

async function slack(watch: Watch, method: string, body: Record<string, unknown>): Promise<void> {
  if (!watch.token) return
  try {
    await settings.slackFetch(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${watch.token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel_id: watch.channel, thread_ts: watch.threadTs, ...body }),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    })
  } catch {
    return
  }
}

async function showStatus(watch: Watch, status: string): Promise<void> {
  watch.status = status
  watch.sentAt = settings.now()
  await slack(watch, 'assistant.threads.setStatus', { status })
}

async function readProgress(watch: Watch): Promise<ProgressResponse | undefined> {
  try {
    const answer = await settings.agentFetch(
      `${responsesUrl(watch.agent.endpoint)}/${encodeURIComponent(watch.responseId)}`,
      {
        headers: agentHeaders(watch.agent),
        redirect: 'error',
        signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      },
    )
    if (!answer.ok) return undefined
    const parsed = progressSchema.safeParse(await answer.json())
    return parsed.success && parsed.data.id === watch.responseId ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function cancelResponse(watch: Watch): Promise<boolean> {
  try {
    const answer = await settings.agentFetch(
      `${responsesUrl(watch.agent.endpoint)}/${encodeURIComponent(watch.responseId)}/cancel`,
      {
        method: 'POST',
        headers: agentHeaders(watch.agent),
        redirect: 'error',
        signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      },
    )
    if (!answer.ok) return false
    const parsed = progressSchema.safeParse(await answer.json())
    return parsed.success && parsed.data.status === 'cancelled'
  } catch {
    return false
  }
}

function schedule(watch: Watch): void {
  if (watch.ended) return
  watch.timer = setTimeout(() => void tick(watch), settings.pollMs)
  watch.timer.unref?.()
}

async function finish(watch: Watch): Promise<void> {
  watch.ended = true
  clearTimeout(watch.timer)
  if (watches.get(watch.requestId) === watch) watches.delete(watch.requestId)
  await showStatus(watch, '')
  await slack(watch, 'agents.sessions.setStatus', { status: 'active' })
}

async function tick(watch: Watch): Promise<void> {
  if (watch.ended) return
  if (settings.now() - watch.startedAt > settings.maxMs) return finish(watch)
  const response = await readProgress(watch)
  if (watch.ended) return
  if (!response) {
    watch.failures += 1
    if (watch.failures >= settings.maxFailures) return finish(watch)
    return schedule(watch)
  }
  watch.failures = 0
  if (!RUNNING_STATUSES.has(response.status)) return finish(watch)
  const line = progressLine(response)
  const status = (line && narrationStatus(line)) || watch.status
  if (status !== watch.status || settings.now() - watch.sentAt >= settings.keepAliveMs) {
    await showStatus(watch, status)
  }
  schedule(watch)
}

export function watchAgentResponse(request: Request, agent: BoardAgent, responseId: string): void {
  if (!request.slack || !agent.model) return
  const previous = watches.get(request.id)
  if (previous) {
    previous.ended = true
    clearTimeout(previous.timer)
  }
  const watch: Watch = {
    requestId: request.id,
    responseId,
    agent,
    channel: request.slack.channel,
    threadTs: request.slack.threadTs,
    token: boardBotToken(request.boardId) ?? fallbackToken,
    status: '',
    sentAt: 0,
    startedAt: settings.now(),
    failures: 0,
    ended: false,
  }
  watches.set(request.id, watch)
  void slack(watch, 'agents.sessions.setStatus', { status: 'processing' }).then(() =>
    watch.ended ? undefined : showStatus(watch, ruleMessages().agentWorking),
  )
  schedule(watch)
}

export type StopResult = 'stopped' | 'not_confirmed' | 'idle'

export async function stopAgentResponse(input: {
  channel: string
  threadTs: string
  stoppedBy?: string
}): Promise<StopResult> {
  const request = findRequestBySlackThread(input.channel, input.threadTs)
  if (!request) return 'idle'
  return stopRequestResponse(request.id, input.stoppedBy)
}

export async function stopRequestResponse(requestId: string, stoppedBy?: string): Promise<StopResult> {
  const watch = watches.get(requestId)
  if (!watch) return 'idle'
  watch.ended = true
  clearTimeout(watch.timer)
  const confirmed = await cancelResponse(watch)
  await finish(watch)
  if (confirmed) markDeliveryCancelled(requestId, watch.responseId)
  insertActivity({
    requestId,
    kind: 'internal_note',
    at: new Date(settings.now()).toISOString(),
    origin: 'system',
    data: { text: ruleMessages().agentStopped(watch.agent.name, stoppedBy, confirmed) },
  })
  return confirmed ? 'stopped' : 'not_confirmed'
}
