import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, getBoard, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { addMessage, createRequest, getRequest, listActivities } from '../domain/requests.js'
import type { AgentTriage, Attachment, RequestEvent } from '../domain/types.js'
import { boardSettingsSchema } from '../server/schemas.js'
import { deliverEvent } from './dispatcher.js'
import { mentionsAgent } from './triage.js'

const AGENT_ENDPOINT = 'https://agent.example.com/messages'
const TRIAGE_URL = 'https://models.example.com/v1'

const QUESTIONS = [
  { name: 'thanks', instructions: 'Is the new message only a thank-you?' },
  { name: 'acknowledgement', instructions: 'Is the new message only an ok?' },
  { name: 'teamTalk', instructions: 'Is the new message people talking to each other?' },
  { name: 'agentLeft', instructions: 'Was the agent asked to leave and not called back?' },
]

const TRIAGE: AgentTriage = {
  enabled: true,
  classifiers: [
    { kind: 'decisions', model: 'decision-model' },
    { kind: 'chat', model: 'small-model' },
  ],
  questions: QUESTIONS,
  threshold: 0.9,
}

interface Setup {
  requestId: string
  requester: string
  teammate: string
}

function setup(): Setup {
  openTestDatabase()
  clearRequestEventListeners()
  process.env.AGENT_TRIAGE_URL = TRIAGE_URL
  process.env.AGENT_TRIAGE_API_KEY = 'triage-key'
  createBoard({
    id: 'tech',
    name: 'Tech',
    prefix: 'REQ-',
    settings: {
      ...defaultSettings(),
      agent: {
        enabled: true,
        name: 'Helper Bot',
        slackUsername: 'Helper',
        endpoint: AGENT_ENDPOINT,
        triage: TRIAGE,
      },
    },
  })
  const requester = upsertSlackPerson({ slackUserId: 'U0000000001', name: 'Ana Souza' }).id
  const teammate = upsertSlackPerson({ slackUserId: 'U0000000002', name: 'Bruno Lima' }).id
  const request = createRequest({
    boardId: 'tech',
    title: 'Export is empty',
    description: 'The CSV has no rows',
    requesterId: requester,
  })
  return { requestId: request.id, requester, teammate }
}

function setTriage(triage: AgentTriage): void {
  const board = getBoard('tech')
  if (!board?.settings.agent) throw new Error('board without agent')
  updateBoard('tech', { settings: { ...board.settings, agent: { ...board.settings.agent, triage } } })
}

function comment(
  requestId: string,
  text: string,
  actorId: string,
  voice: 'requester' | 'team' = 'requester',
  attachments?: Attachment[],
): RequestEvent {
  const activity = addMessage({ requestId, text, voice, actorId, origin: 'slack', attachments })
  const request = getRequest(requestId)
  if (!activity || !request) throw new Error('message not stored')
  return { name: 'request.commented', request, activity, actorId }
}

type Probabilities = Record<string, number>

function low(overrides: Probabilities = {}): Probabilities {
  return { thanks: 0.05, acknowledgement: 0.05, teamTalk: 0.05, agentLeft: 0.05, ...overrides }
}

function decisionsReply(probabilities: Probabilities): Response {
  return new Response(
    JSON.stringify({
      answers: Object.entries(probabilities).map(([name, probability]) => ({
        type: 'predicate',
        name,
        probability,
      })),
    }),
    { status: 200 },
  )
}

function chatReply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
  })
}

function classifiers(
  decisions: () => Response | Promise<Response>,
  chat?: () => Response | Promise<Response>,
) {
  return vi.fn(async (url: string | URL | Request) => {
    const address = String(url)
    if (address.endsWith('/decisions')) return decisions()
    if (address.endsWith('/chat/completions') && chat) return chat()
    return new Response('not found', { status: 404 })
  })
}

function agentAccepts() {
  return vi.fn(async () => new Response('{"messageId":"m1"}', { status: 202 }))
}

const noSleep = async () => {}

function notes(requestId: string) {
  return listActivities(requestId).filter((activity) => activity.kind === 'internal_note')
}

function bodyOf(fetchMock: ReturnType<typeof vi.fn>, call: number) {
  const [url, init] = fetchMock.mock.calls[call] as unknown as [string, RequestInit]
  return { url, init, body: JSON.parse(init.body as string) }
}

describe('triage before waking the agent', () => {
  let ctx: Setup

  beforeEach(() => {
    ctx = setup()
  })

  afterEach(() => {
    delete process.env.AGENT_TRIAGE_URL
    delete process.env.AGENT_TRIAGE_API_KEY
    vi.restoreAllMocks()
  })

  it.each([
    ['a question', 'Is there any news on this?'],
    ['a request', 'Can you also export the archived rows?'],
    ['a correction', 'Sorry, it is the PDF export, not the CSV'],
    ['an outcome that worked', 'funcionou, obrigada!'],
    ['an outcome that did not', 'não resolveu, continua vazio'],
  ])('wakes the agent for %s, when no question reaches the threshold', async (_case, text) => {
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 0.6 })))
    const fetchImpl = agentAccepts()
    const record = await deliverEvent(comment(ctx.requestId, text, ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(record?.status).toBe('delivered')
    expect(notes(ctx.requestId)).toEqual([])
  })

  it.each([
    ['a bare thanks', 'obrigada!', 'thanks'],
    ['a bare ok', 'ok', 'acknowledgement'],
    ['people talking to each other', '@Bruno Lima can you take a look later?', 'teamTalk'],
    ['a thread where the agent was asked to leave', 'Bruno, I will call the school today', 'agentLeft'],
  ])('holds back %s and records the question as a team note', async (_case, text, question) => {
    const emitted: RequestEvent[] = []
    const triageFetch = classifiers(() => decisionsReply(low({ [question]: 0.97 })))
    const fetchImpl = agentAccepts()
    const event = comment(ctx.requestId, text, ctx.requester)
    onRequestEvent((next) => {
      emitted.push(next)
    })
    const record = await deliverEvent(event, { fetchImpl, triageFetch, sleep: noSleep })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(record?.status).toBe('skipped')
    expect(emitted).toEqual([])
    const [note] = notes(ctx.requestId)
    expect(note?.origin).toBe('system')
    expect(note?.data.text).toBe(`Helper Bot was not woken for this message: ${question} (0.97)`)
    expect(note?.data.triage).toEqual({
      activityId: event.activity?.id,
      question,
      probability: 0.97,
      model: 'decision-model',
    })
  })

  it('asks the decisions endpoint one predicate per question, with the request and its earlier messages', async () => {
    comment(ctx.requestId, 'Export is empty since Monday', ctx.requester)
    addMessage({ requestId: ctx.requestId, text: 'Can I close it?', voice: 'agent', origin: 'agent' })
    const event = comment(ctx.requestId, 'ok', ctx.requester)
    comment(ctx.requestId, 'A later message', ctx.teammate, 'team')
    const triageFetch = classifiers(() => decisionsReply(low()))
    await deliverEvent(event, { fetchImpl: agentAccepts(), triageFetch, sleep: noSleep })
    const { url, init, body } = bodyOf(triageFetch, 0)
    expect(url).toBe(`${TRIAGE_URL}/decisions`)
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer triage-key')
    expect(body.model).toBe('decision-model')
    expect(body.questions).toEqual(QUESTIONS.map((question) => ({ type: 'predicate', ...question })))
    expect(body.input).toContain('The agent of this board is "Helper Bot".')
    expect(body.input).toContain(`Request ${ctx.requestId}: Export is empty`)
    expect(body.input).toContain('Stage: new')
    expect(body.input).toContain('- [requester] Ana Souza: Export is empty since Monday')
    expect(body.input).toContain('- [agent] Helper Bot: Can I close it?')
    expect(body.input).toContain('New message from Ana Souza (requester side):\n"""\nok\n"""')
    expect(body.input).not.toContain('A later message')
  })

  it('wakes the agent without asking anyone when the message names it', async () => {
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 1 })))
    const fetchImpl = agentAccepts()
    await deliverEvent(comment(ctx.requestId, 'valeu, @Helper!', ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('wakes the agent without asking anyone when the message mentions the board bot in Slack', async () => {
    const triageFetch = classifiers(() => decisionsReply(low({ teamTalk: 1 })))
    const fetchImpl = agentAccepts()
    const activity = addMessage({
      requestId: ctx.requestId,
      text: '@Propolis can you check this one?',
      voice: 'requester',
      actorId: ctx.requester,
      origin: 'slack',
      summoned: true,
    })
    const request = getRequest(ctx.requestId)
    if (!activity || !request) throw new Error('message not stored')
    const record = await deliverEvent(
      { name: 'request.commented', request, activity, actorId: ctx.requester },
      { fetchImpl, triageFetch, sleep: noSleep },
    )
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(record?.status).toBe('delivered')
  })

  it('wakes the agent without asking anyone when the message has files', async () => {
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 1 })))
    const fetchImpl = agentAccepts()
    const files = [{ name: 'shot.png', url: 'https://files.example.com/shot.png', mimetype: 'image/png' }]
    await deliverEvent(comment(ctx.requestId, 'ok', ctx.requester, 'requester', files), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('screens the same event once', async () => {
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 0.99 })))
    const event = comment(ctx.requestId, 'thanks', ctx.requester)
    await deliverEvent(event, { fetchImpl: agentAccepts(), triageFetch, sleep: noSleep })
    const again = await deliverEvent(event, { fetchImpl: agentAccepts(), triageFetch, sleep: noSleep })
    expect(triageFetch).toHaveBeenCalledTimes(1)
    expect(again?.status).toBe('skipped')
    expect(notes(ctx.requestId)).toHaveLength(1)
  })

  it('leaves new requests to the agent', async () => {
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 1 })))
    const fetchImpl = agentAccepts()
    const request = getRequest(ctx.requestId)
    if (!request) throw new Error('request missing')
    await deliverEvent({ name: 'request.created', request }, { fetchImpl, triageFetch, sleep: noSleep })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does nothing new on a board with triage off', async () => {
    setTriage({ ...TRIAGE, enabled: false })
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 1 })))
    const fetchImpl = agentAccepts()
    await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('honours the board threshold', async () => {
    setTriage({ ...TRIAGE, threshold: 0.99 })
    const triageFetch = classifiers(() => decisionsReply(low({ thanks: 0.97 })))
    const fetchImpl = agentAccepts()
    await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  describe('falls back to the next classifier', () => {
    const failures: [string, () => Response | Promise<Response>][] = [
      ['answers with an error', () => new Response('overloaded', { status: 503 })],
      [
        'times out',
        () => {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
        },
      ],
      [
        'refuses a question',
        () =>
          new Response(
            JSON.stringify({
              answers: [
                { type: 'refusal', name: 'thanks' },
                ...QUESTIONS.slice(1).map(({ name }) => ({ type: 'predicate', name, probability: 0.1 })),
              ],
            }),
          ),
      ],
      ['leaves a question out', () => decisionsReply({ thanks: 0.99 })],
      ['answers something else', () => new Response('<html></html>', { status: 200 })],
    ]

    it.each(failures)('when the first one %s', async (_case, broken) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const triageFetch = classifiers(broken, () => chatReply(JSON.stringify(low({ thanks: 0.95 }))))
      const fetchImpl = agentAccepts()
      const record = await deliverEvent(comment(ctx.requestId, 'obrigada!', ctx.requester), {
        fetchImpl,
        triageFetch,
        sleep: noSleep,
      })
      expect(triageFetch).toHaveBeenCalledTimes(2)
      const { url, body } = bodyOf(triageFetch, 1)
      expect(url).toBe(`${TRIAGE_URL}/chat/completions`)
      expect(body.model).toBe('small-model')
      expect(body.messages[0].content).toContain('- thanks: Is the new message only a thank-you?')
      expect(body.messages[0].content).toContain('New message from Ana Souza')
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(record?.status).toBe('skipped')
      expect(notes(ctx.requestId)[0]?.data.triage).toMatchObject({ model: 'small-model', question: 'thanks' })
    })
  })

  describe('fails open', () => {
    it.each([
      ['every classifier fails', () => new Response('down', { status: 500 })],
      ['the fallback answers no JSON', () => chatReply('I think it is just thanks')],
      [
        'the fallback answers a probability out of range',
        () => chatReply(JSON.stringify(low({ thanks: 7 }))),
      ],
    ])('wakes the agent when %s', async (_case, fallback) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const triageFetch = classifiers(() => new Response('down', { status: 500 }), fallback)
      const fetchImpl = agentAccepts()
      const record = await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
        fetchImpl,
        triageFetch,
        sleep: noSleep,
      })
      expect(triageFetch).toHaveBeenCalledTimes(2)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(record?.status).toBe('delivered')
      expect(notes(ctx.requestId)).toEqual([])
    })

    it('wakes the agent when the server has no triage address or key', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      delete process.env.AGENT_TRIAGE_API_KEY
      const triageFetch = classifiers(() => decisionsReply(low({ thanks: 1 })))
      const fetchImpl = agentAccepts()
      await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
        fetchImpl,
        triageFetch,
        sleep: noSleep,
      })
      expect(triageFetch).not.toHaveBeenCalled()
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })
  })
})

describe('triage settings and helpers', () => {
  it('accepts classifiers and questions in the board settings and refuses an unknown kind', () => {
    const agent = { enabled: true, name: 'Helper', endpoint: AGENT_ENDPOINT }
    const settings = (triage: unknown) => ({ ...defaultSettings(), agent: { ...agent, triage } })
    expect(boardSettingsSchema.safeParse(settings(TRIAGE)).success).toBe(true)
    expect(
      boardSettingsSchema.safeParse(settings({ ...TRIAGE, classifiers: [{ kind: 'magic', model: 'x' }] }))
        .success,
    ).toBe(false)
    expect(boardSettingsSchema.safeParse(settings({ ...TRIAGE, questions: [] })).success).toBe(false)
  })

  it('finds the agent by name or Slack name, ignoring case and accents', () => {
    const agent = {
      enabled: true,
      name: 'Suporte Técnico',
      slackUsername: 'Helper',
      endpoint: AGENT_ENDPOINT,
    }
    expect(mentionsAgent(agent, 'suporte tecnico, pode ver?')).toBe(true)
    expect(mentionsAgent(agent, '@helper olha isso')).toBe(true)
    expect(mentionsAgent(agent, 'helpers are busy')).toBe(false)
    expect(mentionsAgent(agent, 'obrigada!')).toBe(false)
  })
})
