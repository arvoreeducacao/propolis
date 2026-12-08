import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, getBoard, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { addMessage, createRequest, getRequest, listActivities } from '../domain/requests.js'
import type { Attachment, BoardAgent, RequestEvent } from '../domain/types.js'
import { deliverEvent } from './dispatcher.js'
import { mentionsAgent, triageEndpoint } from './triage.js'

const AGENT_ENDPOINT = 'https://agent.example.com/messages'
const TRIAGE_URL = 'https://models.example.com/v1'

interface Setup {
  requestId: string
  requester: string
  teammate: string
}

function setup(triage: BoardAgent['triage'] = { enabled: true, model: 'small-model' }): Setup {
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
        triage,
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

function comment(
  requestId: string,
  text: string,
  actorId: string,
  voice: 'requester' | 'team' | 'agent' = 'requester',
  attachments?: Attachment[],
): RequestEvent {
  const activity = addMessage({ requestId, text, voice, actorId, origin: 'slack', attachments })
  const request = getRequest(requestId)
  if (!activity || !request) throw new Error('message not stored')
  return { name: 'request.commented', request, activity, actorId }
}

function modelAnswer(answer: unknown) {
  return vi.fn(
    async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }] }),
        {
          status: 200,
        },
      ),
  )
}

function agentAccepts() {
  return vi.fn(async () => new Response('{"messageId":"m1"}', { status: 202 }))
}

const noSleep = async () => {}

function notes(requestId: string) {
  return listActivities(requestId).filter((activity) => activity.kind === 'internal_note')
}

describe('triage before waking the agent', () => {
  let ctx: Setup

  beforeEach(() => {
    ctx = setup()
  })

  afterEach(() => {
    delete process.env.AGENT_TRIAGE_URL
    delete process.env.AGENT_TRIAGE_API_KEY
  })

  it.each([
    ['a question', 'Is there any news on this?', 'question'],
    ['a request', 'Can you also export the archived rows?', 'request'],
    ['a correction', 'Sorry, it is the PDF export, not the CSV', 'correction'],
    ['an outcome that worked', 'funcionou, obrigada!', 'outcome'],
    ['an outcome that did not', 'não resolveu, continua vazio', 'outcome'],
  ])('wakes the agent for %s', async (_case, text, category) => {
    const triageFetch = modelAnswer({ wake: true, category, confidence: 0.9, reason: 'needs the agent' })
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
    ['people talking to each other', '@Bruno Lima can you take a look later?', 'team_conversation'],
    [
      'a thread where the agent was asked to leave',
      'Bruno, I will call the school today',
      'agent_asked_to_leave',
    ],
  ])('holds back %s and records the reason as a team note', async (_case, text, category) => {
    const emitted: RequestEvent[] = []
    const triageFetch = modelAnswer({
      wake: false,
      category,
      confidence: 0.95,
      reason: 'nothing for the agent',
    })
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
    expect(note?.data.text).toBe('Helper Bot was not woken for this message: nothing for the agent')
    expect(note?.data.triage).toEqual({
      activityId: event.activity?.id,
      category,
      confidence: 0.95,
      model: 'small-model',
    })
  })

  it('wakes the agent without asking the model when the message names it', async () => {
    const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 1, reason: 'thanks' })
    const fetchImpl = agentAccepts()
    await deliverEvent(comment(ctx.requestId, 'valeu, @Helper!', ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('wakes the agent without asking the model when the message has files', async () => {
    const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 1, reason: 'thanks' })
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

  it('sends the model the request, the earlier messages and the new one', async () => {
    comment(ctx.requestId, 'Export is empty since Monday', ctx.requester)
    addMessage({ requestId: ctx.requestId, text: 'Can I close it?', voice: 'agent', origin: 'agent' })
    const triageFetch = modelAnswer({
      wake: true,
      category: 'answer',
      confidence: 0.9,
      reason: 'answers the agent',
    })
    await deliverEvent(comment(ctx.requestId, 'ok', ctx.requester), {
      fetchImpl: agentAccepts(),
      triageFetch,
      sleep: noSleep,
    })
    const [url, init] = triageFetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${TRIAGE_URL}/chat/completions`)
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer triage-key')
    const body = JSON.parse(init.body as string)
    expect(body.model).toBe('small-model')
    const [system, user] = body.messages
    expect(system.content).toContain('Helper Bot')
    expect(system.content).toContain('"it worked"')
    expect(system.content).toContain('agent_asked_to_leave')
    expect(user.content).toContain(`Request ${ctx.requestId}: Export is empty`)
    expect(user.content).toContain('Stage: new')
    expect(user.content).toContain('- [requester] Ana Souza: Export is empty since Monday')
    expect(user.content).toContain('- [agent] Helper Bot: Can I close it?')
    expect(user.content).toContain('New message from Ana Souza (requester side):\n"""\nok\n"""')
  })

  it('asks the model once for the same event', async () => {
    const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 0.95, reason: 'thanks' })
    const event = comment(ctx.requestId, 'thanks', ctx.requester)
    await deliverEvent(event, { fetchImpl: agentAccepts(), triageFetch, sleep: noSleep })
    const again = await deliverEvent(event, { fetchImpl: agentAccepts(), triageFetch, sleep: noSleep })
    expect(triageFetch).toHaveBeenCalledTimes(1)
    expect(again?.status).toBe('skipped')
    expect(notes(ctx.requestId)).toHaveLength(1)
  })

  it('leaves new requests and other events to the agent', async () => {
    const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 1, reason: 'thanks' })
    const fetchImpl = agentAccepts()
    const request = getRequest(ctx.requestId)
    if (!request) throw new Error('request missing')
    await deliverEvent({ name: 'request.created', request }, { fetchImpl, triageFetch, sleep: noSleep })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does nothing new on a board with triage off', async () => {
    const board = getBoard('tech')
    if (!board?.settings.agent) throw new Error('board without agent')
    updateBoard('tech', {
      settings: {
        ...board.settings,
        agent: { ...board.settings.agent, triage: { enabled: false, model: 'small-model' } },
      },
    })
    const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 1, reason: 'thanks' })
    const fetchImpl = agentAccepts()
    await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
      fetchImpl,
      triageFetch,
      sleep: noSleep,
    })
    expect(triageFetch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  describe('fails open', () => {
    const cases: [string, () => ReturnType<typeof vi.fn>][] = [
      [
        'the model answers with an error',
        () => vi.fn(async () => new Response('overloaded', { status: 503 })),
      ],
      [
        'the model times out',
        () =>
          vi.fn(async () => {
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
          }),
      ],
      [
        'the answer is not the expected JSON',
        () =>
          vi.fn(
            async () =>
              new Response(
                JSON.stringify({ choices: [{ message: { content: 'I think it is just thanks' } }] }),
                {
                  status: 200,
                },
              ),
          ),
      ],
      [
        'the reply is not a completion',
        () => vi.fn(async () => new Response('<html></html>', { status: 200 })),
      ],
      [
        'the model is not sure enough',
        () => modelAnswer({ wake: false, category: 'thanks', confidence: 0.6, reason: 'probably thanks' }),
      ],
      [
        'the model holds back for a reason outside the list',
        () => modelAnswer({ wake: false, category: 'spam', confidence: 0.99, reason: 'looks like spam' }),
      ],
    ]

    it.each(cases)('wakes the agent when %s', async (_case, make) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const triageFetch = make()
      const fetchImpl = agentAccepts()
      const record = await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
        fetchImpl,
        triageFetch: triageFetch as unknown as typeof fetch,
        sleep: noSleep,
      })
      expect(triageFetch).toHaveBeenCalledTimes(1)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(record?.status).toBe('delivered')
      expect(notes(ctx.requestId)).toEqual([])
      error.mockRestore()
    })

    it('wakes the agent when the server has no triage model configured', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      delete process.env.AGENT_TRIAGE_API_KEY
      const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 1, reason: 'thanks' })
      const fetchImpl = agentAccepts()
      await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
        fetchImpl,
        triageFetch,
        sleep: noSleep,
      })
      expect(triageFetch).not.toHaveBeenCalled()
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      error.mockRestore()
    })

    it('honours a stricter confidence set on the board', async () => {
      const board = getBoard('tech')
      if (!board?.settings.agent) throw new Error('board without agent')
      updateBoard('tech', {
        settings: {
          ...board.settings,
          agent: {
            ...board.settings.agent,
            triage: { enabled: true, model: 'small-model', minConfidence: 0.99 },
          },
        },
      })
      const triageFetch = modelAnswer({ wake: false, category: 'thanks', confidence: 0.95, reason: 'thanks' })
      const fetchImpl = agentAccepts()
      await deliverEvent(comment(ctx.requestId, 'thanks', ctx.requester), {
        fetchImpl,
        triageFetch,
        sleep: noSleep,
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })
  })
})

describe('triage helpers', () => {
  afterEach(() => {
    delete process.env.AGENT_TRIAGE_URL
    delete process.env.AGENT_TRIAGE_API_KEY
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

  it('builds the chat completions address from a base URL', () => {
    process.env.AGENT_TRIAGE_URL = 'https://models.example.com/v1/'
    process.env.AGENT_TRIAGE_API_KEY = 'key'
    expect(triageEndpoint()?.url).toBe('https://models.example.com/v1/chat/completions')
    process.env.AGENT_TRIAGE_URL = 'https://models.example.com/v1/chat/completions'
    expect(triageEndpoint()?.url).toBe('https://models.example.com/v1/chat/completions')
    delete process.env.AGENT_TRIAGE_API_KEY
    expect(triageEndpoint()).toBeUndefined()
  })
})
