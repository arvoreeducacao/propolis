import { z } from 'zod'
import { getPerson } from '../domain/people.js'
import { listActivities } from '../domain/requests.js'
import type {
  Activity,
  AgentTriage,
  BoardAgent,
  RequestEvent,
  TriageClassifier,
  TriageClassifierKind,
  TriageQuestion,
} from '../domain/types.js'
import { eventAttachments, eventUnreadableFiles } from './attachments.js'

export interface TriageVerdict {
  wake: boolean
  reason: string
  source: 'rule' | 'classifier' | 'fallback'
  question?: string
  probability?: number
  model?: string
}

export interface TriageOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface ClassifierCall {
  baseUrl: string
  apiKey: string
  model: string
  input: string
  questions: TriageQuestion[]
  fetchImpl: typeof fetch
  signal: AbortSignal
}

export type ClassifierImpl = (call: ClassifierCall) => Promise<Record<string, number>>

export const DEFAULT_THRESHOLD = 0.9
const DEFAULT_TIMEOUT_MS = 10_000
const RECENT_MESSAGES = 8
const MAX_MESSAGE = 600
const MAX_NEW_MESSAGE = 2000

const decisionsSchema = z.object({
  answers: z.array(
    z
      .object({ type: z.string(), name: z.string(), probability: z.number().min(0).max(1).optional() })
      .passthrough(),
  ),
})

const completionSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullish() }).passthrough() }).passthrough())
    .min(1),
})

const probabilitiesSchema = z.record(z.string(), z.number().min(0).max(1))

function endpoint(baseUrl: string, path: string): string {
  const url = new URL(baseUrl)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path}`
  return url.toString()
}

async function postJson(call: ClassifierCall, path: string, body: unknown): Promise<unknown> {
  const response = await call.fetchImpl(endpoint(call.baseUrl, path), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${call.apiKey}` },
    body: JSON.stringify(body),
    signal: call.signal,
    redirect: 'error',
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`http ${response.status}: ${text.slice(0, 200)}`)
  return JSON.parse(text)
}

function complete(
  questions: TriageQuestion[],
  probabilities: Record<string, number>,
): Record<string, number> {
  const missing = questions.filter((question) => probabilities[question.name] === undefined)
  if (missing.length > 0)
    throw new Error(`no answer for ${missing.map((question) => question.name).join(', ')}`)
  return Object.fromEntries(
    questions.map((question) => [question.name, probabilities[question.name] as number]),
  )
}

const decisions: ClassifierImpl = async (call) => {
  const parsed = decisionsSchema.parse(
    await postJson(call, 'decisions', {
      model: call.model,
      input: call.input,
      questions: call.questions.map(({ name, instructions }) => ({ type: 'predicate', name, instructions })),
    }),
  )
  const probabilities: Record<string, number> = {}
  for (const answer of parsed.answers) {
    if (answer.type !== 'predicate' || typeof answer.probability !== 'number') {
      throw new Error(`${answer.type} for ${answer.name}`)
    }
    probabilities[answer.name] = answer.probability
  }
  return complete(call.questions, probabilities)
}

export function chatPrompt(input: string, questions: TriageQuestion[]): string {
  return [
    input,
    '',
    'For each question below, give the probability, from 0 to 1, that the answer is yes.',
    ...questions.map((question) => `- ${question.name}: ${question.instructions}`),
    '',
    `Answer with only one JSON object and no other text, with these keys: ${questions.map((question) => `"${question.name}"`).join(', ')}.`,
  ].join('\n')
}

function parseProbabilities(content: string): Record<string, number> {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error(`unreadable answer: ${content.slice(0, 200)}`)
  return probabilitiesSchema.parse(JSON.parse(content.slice(start, end + 1)))
}

const chat: ClassifierImpl = async (call) => {
  const completion = completionSchema.parse(
    await postJson(call, 'chat/completions', {
      model: call.model,
      messages: [{ role: 'user', content: chatPrompt(call.input, call.questions) }],
    }),
  )
  return complete(call.questions, parseProbabilities(completion.choices[0]?.message.content ?? ''))
}

export const CLASSIFIERS: Record<TriageClassifierKind, ClassifierImpl> = { decisions, chat }

export function triageServer(): { baseUrl: string; apiKey: string } | undefined {
  const baseUrl = process.env.AGENT_TRIAGE_URL?.trim()
  const apiKey = process.env.AGENT_TRIAGE_API_KEY?.trim()
  return baseUrl && apiKey ? { baseUrl, apiKey } : undefined
}

export function triageApplies(agent: BoardAgent, event: RequestEvent): boolean {
  const triage = agent.triage
  return (
    Boolean(triage?.enabled && triage.classifiers.length > 0 && triage.questions.length > 0) &&
    event.name === 'request.commented'
  )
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

function authorName(activity: Activity, agent: BoardAgent): string {
  if (activity.voice === 'agent') return agent.name || 'agent'
  return (activity.actorId && getPerson(activity.actorId)?.name) || 'someone'
}

function messageLine(activity: Activity, agent: BoardAgent): string {
  const text = String(activity.data.text ?? '').trim() || '(no text)'
  return `- [${activity.voice ?? 'unknown'}] ${authorName(activity, agent)}: ${clip(text, MAX_MESSAGE)}`
}

function recentMessages(event: RequestEvent, agent: BoardAgent): string[] {
  const current = event.activity?.id ?? Number.POSITIVE_INFINITY
  return listActivities(event.request.id)
    .filter((activity) => activity.kind === 'message' && activity.id < current)
    .slice(-RECENT_MESSAGES)
    .map((activity) => messageLine(activity, agent))
}

function personName(id: string | undefined): string {
  if (!id) return 'nobody'
  return getPerson(id)?.name ?? id
}

export function triageInput(event: RequestEvent, agent: BoardAgent): string {
  const { request, activity } = event
  const recent = recentMessages(event, agent)
  const text = String(activity?.data.text ?? '').trim()
  return [
    `The agent of this board is "${agent.name}".`,
    `Request ${request.id}: ${request.title}`,
    `Stage: ${request.stage}${request.resolution ? ` (${request.resolution})` : ''}`,
    `Requester: ${personName(request.requesterId)}`,
    `Owner: ${personName(request.ownerId)}`,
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

function wake(reason: string, source: TriageVerdict['source']): TriageVerdict {
  return { wake: true, reason, source }
}

async function classify(
  classifier: TriageClassifier,
  server: { baseUrl: string; apiKey: string },
  input: string,
  questions: TriageQuestion[],
  options: TriageOptions,
): Promise<Record<string, number>> {
  const impl = CLASSIFIERS[classifier.kind]
  if (!impl) throw new Error(`unknown classifier kind ${classifier.kind}`)
  return impl({
    ...server,
    model: classifier.model,
    input,
    questions,
    fetchImpl: options.fetchImpl ?? fetch,
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  })
}

async function screen(
  triage: AgentTriage,
  questions: TriageQuestion[],
  input: string,
  options: TriageOptions,
): Promise<TriageVerdict> {
  const server = triageServer()
  if (!server) {
    console.error('agent triage is on but AGENT_TRIAGE_URL or AGENT_TRIAGE_API_KEY is not set')
    return wake('triage is not configured on the server', 'fallback')
  }
  const threshold = triage.threshold ?? DEFAULT_THRESHOLD
  const failures: string[] = []
  for (const classifier of triage.classifiers) {
    let probabilities: Record<string, number>
    try {
      probabilities = await classify(classifier, server, input, questions, options)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.push(`${classifier.model}: ${message}`)
      console.error('agent triage classifier failed', classifier.model, message)
      continue
    }
    const [question, probability] = Object.entries(probabilities).sort(([, a], [, b]) => b - a)[0] as [
      string,
      number,
    ]
    const found = { question, probability, model: classifier.model }
    if (probability >= threshold) {
      return {
        wake: false,
        reason: `${question} (${probability.toFixed(2)})`,
        source: 'classifier',
        ...found,
      }
    }
    return { wake: true, reason: `no question reached ${threshold}`, source: 'classifier', ...found }
  }
  return wake(`every classifier failed: ${failures.join('; ')}`, 'fallback')
}

export async function triageMessage(
  agent: BoardAgent,
  event: RequestEvent,
  options: TriageOptions = {},
): Promise<TriageVerdict> {
  const triage = agent.triage
  if (!triage) return wake('triage is off', 'rule')
  const text = String(event.activity?.data.text ?? '').trim()
  if (!text) return wake('the message has no text', 'rule')
  if (eventAttachments(event).length > 0 || eventUnreadableFiles(event).length > 0) {
    return wake('the message has files', 'rule')
  }
  if (mentionsAgent(agent, text)) return wake('the message mentions the agent', 'rule')
  return screen(triage, triage.questions, triageInput(event, agent), options)
}

export interface IntakeMessage {
  boardName: string
  authorName: string
  text: string
  hasFiles: boolean
}

export function intakeTriageApplies(agent: BoardAgent | undefined): agent is BoardAgent {
  const triage = agent?.triage
  return Boolean(
    triage?.enabled && triage.classifiers.length > 0 && (triage.intakeQuestions?.length ?? 0) > 0,
  )
}

export function intakeInput(message: IntakeMessage, agent: BoardAgent): string {
  return [
    `The agent of this board is "${agent.name}".`,
    `Board: ${message.boardName}`,
    'A new message was posted in the Slack channel of the board, outside any request thread.',
    'Propolis opens a request for every such message unless it is not a request.',
    '',
    `New message from ${message.authorName}:`,
    '"""',
    clip(message.text, MAX_NEW_MESSAGE),
    '"""',
  ].join('\n')
}

export async function triageIntake(
  agent: BoardAgent,
  message: IntakeMessage,
  options: TriageOptions = {},
): Promise<TriageVerdict> {
  const triage = agent.triage
  const questions = triage?.intakeQuestions ?? []
  if (!triage || questions.length === 0) return wake('intake triage is off', 'rule')
  const text = message.text.trim()
  if (!text) return wake('the message has no text', 'rule')
  if (message.hasFiles) return wake('the message has files', 'rule')
  if (mentionsAgent(agent, text)) return wake('the message mentions the agent', 'rule')
  return screen(triage, questions, intakeInput({ ...message, text }, agent), options)
}
