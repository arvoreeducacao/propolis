import { z } from 'zod'
import { getPerson } from '../domain/people.js'
import { listActivities } from '../domain/requests.js'
import type { Activity, BoardAgent, RequestEvent } from '../domain/types.js'
import { currentLocale } from '../rules/i18n.js'
import { eventAttachments, eventUnreadableFiles } from './attachments.js'

export const SKIP_CATEGORIES = [
  'thanks',
  'acknowledgement',
  'team_conversation',
  'agent_asked_to_leave',
] as const

const CATEGORIES = [
  'question',
  'request',
  'correction',
  'outcome',
  'mention',
  'answer',
  ...SKIP_CATEGORIES,
  'other',
] as const

export interface TriageVerdict {
  wake: boolean
  category: string
  confidence: number
  reason: string
  source: 'rule' | 'model' | 'fallback'
}

export interface TriageOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export const DEFAULT_MIN_CONFIDENCE = 0.85
const DEFAULT_TIMEOUT_MS = 10_000
const RECENT_MESSAGES = 8
const MAX_MESSAGE = 600
const MAX_NEW_MESSAGE = 2000

const answerSchema = z.object({
  wake: z.boolean(),
  category: z.string(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
})

const completionSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullish() }).passthrough() }).passthrough())
    .min(1),
})

export function triageEndpoint(): { url: string; apiKey: string } | undefined {
  const base = process.env.AGENT_TRIAGE_URL?.trim()
  const apiKey = process.env.AGENT_TRIAGE_API_KEY?.trim()
  if (!base || !apiKey) return undefined
  const url = new URL(base)
  if (!url.pathname.endsWith('/chat/completions')) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`
  }
  return { url: url.toString(), apiKey }
}

export function triageApplies(agent: BoardAgent, event: RequestEvent): boolean {
  return Boolean(agent.triage?.enabled && agent.triage.model) && event.name === 'request.commented'
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}...` : text
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function mentionsAgent(agent: BoardAgent, text: string): boolean {
  const folded = fold(text)
  return [agent.name, agent.slackUsername]
    .map((name) => fold(name?.trim() ?? ''))
    .filter((name) => name.length > 0)
    .some((name) =>
      new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'u').test(folded),
    )
}

function wake(reason: string, source: TriageVerdict['source'], category = 'other'): TriageVerdict {
  return { wake: true, category, confidence: 1, reason, source }
}

function authorName(activity: Activity, agent: BoardAgent): string {
  if (activity.voice === 'agent') return agent.name || 'agent'
  return (activity.actorId && getPerson(activity.actorId)?.name) || 'someone'
}

function messageLine(activity: Activity, agent: BoardAgent): string {
  const text = String(activity.data.text ?? '').trim() || '(no text)'
  return `- [${activity.voice ?? 'unknown'}] ${authorName(activity, agent)}: ${clip(text, MAX_MESSAGE)}`
}

function recentMessages(event: RequestEvent, agent: BoardAgent): string[] {
  const current = event.activity?.id
  return listActivities(event.request.id)
    .filter((activity) => activity.kind === 'message' && activity.id !== current)
    .slice(-RECENT_MESSAGES)
    .map((activity) => messageLine(activity, agent))
}

function systemPrompt(agentName: string): string {
  const language = currentLocale() === 'pt-BR' ? 'Brazilian Portuguese' : 'English'
  return [
    `You screen new messages on a request thread before they reach the agent "${agentName}".`,
    'Waking the agent costs a full agent turn. Missing a message the agent must act on is worse, so when in doubt, wake it.',
    '',
    'Wake the agent (wake: true) when the new message:',
    '- asks a question or asks for something, from the agent or from nobody in particular (question, request);',
    '- corrects, adds or changes information about the request (correction);',
    '- reports an outcome that changes the request, such as "it worked", "still broken", "it did not fix it", "same error" (outcome);',
    '- answers a question the agent asked, even with a short "ok", "yes" or "can close" (answer);',
    '- mentions or addresses the agent, or calls it back after it was asked to leave (mention);',
    '- is anything else, or you are not sure (other).',
    '',
    'Do not wake the agent (wake: false) only when the new message is clearly one of these:',
    '- thanks: a thank-you and nothing more. A thank-you that also reports an outcome or asks something is not thanks;',
    '- acknowledgement: a bare "ok", "got it", "noted" or an emoji, and the agent asked nothing it answers;',
    '- team_conversation: people talking to each other, such as someone tagging a colleague, with nothing asked of the agent and nothing it must act on;',
    '- agent_asked_to_leave: earlier in the thread a person asked the agent to stop answering or leave this request, nobody called it back since, and the new message does not address the agent.',
    '',
    'Answer with only one JSON object and no other text:',
    `{"wake": true or false, "category": one of ${CATEGORIES.map((category) => `"${category}"`).join(', ')}, "confidence": a number from 0 to 1, "reason": one short sentence in ${language}}`,
  ].join('\n')
}

function userPrompt(event: RequestEvent, agent: BoardAgent): string {
  const { request, activity } = event
  const recent = recentMessages(event, agent)
  const text = String(activity?.data.text ?? '').trim()
  return [
    `Request ${request.id}: ${request.title}`,
    `Stage: ${request.stage}${request.resolution ? ` (${request.resolution})` : ''}`,
    `Requester: ${(getPerson(request.requesterId)?.name ?? request.requesterId) || 'unknown'}`,
    `Owner: ${request.ownerId ? (getPerson(request.ownerId)?.name ?? request.ownerId) : 'nobody'}`,
    '',
    recent.length > 0 ? 'Earlier messages, oldest first:' : 'No earlier messages.',
    ...recent,
    '',
    `New message from ${activity ? authorName(activity, agent) : 'someone'} (${activity?.voice ?? 'unknown'} side):`,
    '"""',
    clip(text, MAX_NEW_MESSAGE),
    '"""',
  ].join('\n')
}

function parseAnswer(content: string): z.infer<typeof answerSchema> | undefined {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const parsed = answerSchema.safeParse(JSON.parse(content.slice(start, end + 1)))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function askModel(
  agent: BoardAgent,
  event: RequestEvent,
  options: TriageOptions,
): Promise<z.infer<typeof answerSchema>> {
  const endpoint = triageEndpoint()
  if (!endpoint) throw new Error('AGENT_TRIAGE_URL or AGENT_TRIAGE_API_KEY is not set')
  const doFetch = options.fetchImpl ?? fetch
  const response = await doFetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${endpoint.apiKey}` },
    body: JSON.stringify({
      model: agent.triage?.model,
      messages: [
        { role: 'system', content: systemPrompt(agent.name) },
        { role: 'user', content: userPrompt(event, agent) },
      ],
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    redirect: 'error',
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`http ${response.status}: ${body.slice(0, 200)}`)
  const completion = completionSchema.safeParse(JSON.parse(body))
  const content = completion.success ? completion.data.choices[0]?.message.content : undefined
  const answer = content ? parseAnswer(content) : undefined
  if (!answer) throw new Error(`unreadable answer: ${(content ?? body).slice(0, 200)}`)
  return answer
}

export async function triageMessage(
  agent: BoardAgent,
  event: RequestEvent,
  options: TriageOptions = {},
): Promise<TriageVerdict> {
  const text = String(event.activity?.data.text ?? '').trim()
  if (!text) return wake('the message has no text', 'rule')
  if (eventAttachments(event).length > 0 || eventUnreadableFiles(event).length > 0) {
    return wake('the message has files', 'rule')
  }
  if (mentionsAgent(agent, text)) return wake('the message mentions the agent', 'rule', 'mention')
  let answer: z.infer<typeof answerSchema>
  try {
    answer = await askModel(agent, event, options)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('agent triage failed, waking the agent', message)
    return wake(`triage failed: ${message}`, 'fallback')
  }
  const reason = clip(answer.reason.trim(), 300) || answer.category
  const verdict: TriageVerdict = { ...answer, reason, source: 'model' }
  if (answer.wake) return verdict
  if (!(SKIP_CATEGORIES as readonly string[]).includes(answer.category)) {
    return { ...verdict, wake: true, source: 'fallback' }
  }
  const minConfidence = agent.triage?.minConfidence ?? DEFAULT_MIN_CONFIDENCE
  if (answer.confidence < minConfidence) return { ...verdict, wake: true, source: 'fallback' }
  return verdict
}
