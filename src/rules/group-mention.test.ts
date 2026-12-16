import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, getBoardOrThrow, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners, onRequestEvent } from '../domain/events.js'
import { addMessage, createRequest, getRequestOrThrow, recordHandoff } from '../domain/requests.js'
import { type Notifier, setNotifier } from '../notify.js'
import { assignFromRotation } from './rotation.js'
import { runRulesTick } from './scheduler.js'

const MENTION = '<!subteam^S03P5DY758C>'
const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('owner by type and group mention', () => {
  const posts: { requestId: string; text: string }[] = []
  const notifierMock: Notifier = {
    async sendDirectMessage() {},
    async postToRequestThread(requestId, text) {
      posts.push({ requestId, text })
    },
    async postToChannel() {
      return undefined
    },
    async threadLink() {
      return undefined
    },
  }

  const previousLocale = process.env.LOCALE

  beforeEach(() => {
    process.env.LOCALE = 'pt-BR'
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T13:00:00Z'))
    openTestDatabase()
    clearRequestEventListeners()
    posts.length = 0
    setNotifier(notifierMock)
    const defaults = defaultSettings()
    createBoard({
      id: 'conteudo',
      name: 'Conteúdo',
      prefix: 'CONT-',
      settings: {
        ...defaults,
        types: [
          { key: 'publishers', label: 'Editoras', color: '#4E9A7A', ownerId: 'slack:MADE' },
          { key: 'collection', label: 'Acervo', color: '#5B7FD6', ownerId: 'slack:NAT' },
          { key: 'other', label: 'Outro', color: '#9A9AA3' },
        ],
        agent: { enabled: true, name: 'Conteúdo', endpoint: 'https://agent.example.com' },
        rotation: [{ personId: 'slack:MADE' }, { personId: 'slack:NAT' }, { personId: 'slack:ENZO' }],
        rules: {
          ...defaults.rules,
          timeZone: 'America/Sao_Paulo',
          workHours: { start: 8, end: 19 },
          escalation: { slackMention: 'S03P5DY758C', afterBusinessDays: 1 },
        },
      },
    })
    onRequestEvent((event) => {
      assignFromRotation(event)
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (previousLocale === undefined) delete process.env.LOCALE
    else process.env.LOCALE = previousLocale
  })

  function setAway(personId: string, until: string, escalation = true) {
    const board = getBoardOrThrow('conteudo')
    updateBoard('conteudo', {
      settings: {
        ...board.settings,
        rotation: board.settings.rotation.map((member) =>
          member.personId === personId ? { ...member, awayUntil: until } : member,
        ),
        rules: {
          ...board.settings.rules,
          escalation: escalation ? board.settings.rules.escalation : undefined,
        },
      },
    })
  }

  function newRequest(type: string) {
    return createRequest({
      boardId: 'conteudo',
      title: 'Pedido',
      requesterId: 'slack:CS',
      type,
      origin: 'slack',
    })
  }

  it('gives a handed off request to the owner of its type', async () => {
    const request = newRequest('collection')
    expect(getRequestOrThrow(request.id).ownerId).toBeUndefined()
    recordHandoff({ requestId: request.id, title: 'Acervo', diagnosis: 'Fora do catálogo' })
    await flush()
    expect(getRequestOrThrow(request.id).ownerId).toBe('slack:NAT')
  })

  it('uses the rotation for a type without an owner', async () => {
    const request = newRequest('other')
    recordHandoff({ requestId: request.id, title: 'Outro', diagnosis: 'Sem dono' })
    await flush()
    expect(getRequestOrThrow(request.id).ownerId).toBe('slack:MADE')
  })

  it('mentions the group in the thread when the owner of the type is away', async () => {
    setAway('slack:MADE', '2026-03-10T03:00:00Z')
    const request = newRequest('publishers')
    recordHandoff({ requestId: request.id, title: 'Editora', diagnosis: 'Negociar' })
    await flush()
    expect(getRequestOrThrow(request.id).ownerId).toBeUndefined()
    expect(posts).toHaveLength(1)
    expect(posts[0]?.text).toContain(MENTION)
    expect(posts[0]?.text).toContain('10/03')
  })

  it('falls back to the rotation when the owner is away and the board has no group', async () => {
    setAway('slack:MADE', '2026-03-10T03:00:00Z', false)
    const request = newRequest('publishers')
    recordHandoff({ requestId: request.id, title: 'Editora', diagnosis: 'Negociar' })
    await flush()
    expect(getRequestOrThrow(request.id).ownerId).not.toBe('slack:MADE')
    expect(posts).toHaveLength(0)
  })

  it('mentions the group once after a business day without an answer from the team', async () => {
    const request = newRequest('collection')
    recordHandoff({ requestId: request.id, title: 'Acervo', diagnosis: 'Fora do catálogo' })
    await flush()
    vi.setSystemTime(new Date('2026-03-02T20:00:00Z'))
    await runRulesTick(new Date('2026-03-02T20:00:00Z'))
    expect(posts).toHaveLength(0)
    await runRulesTick(new Date('2026-03-03T13:00:00Z'))
    await runRulesTick(new Date('2026-03-03T14:00:00Z'))
    expect(posts.map((post) => post.text)).toEqual([
      `${MENTION} este pedido espera o time há 1 dia útil sem resposta. Alguém pode assumir?`,
    ])
  })

  it('keeps the mention out of the thread on a board without Slack notices', async () => {
    const board = getBoardOrThrow('conteudo')
    updateBoard('conteudo', {
      settings: { ...board.settings, rules: { ...board.settings.rules, slackNotices: false } },
    })
    const request = newRequest('collection')
    recordHandoff({ requestId: request.id, title: 'Acervo', diagnosis: 'Fora do catálogo' })
    await flush()
    vi.setSystemTime(new Date('2026-03-02T20:00:00Z'))
    await runRulesTick(new Date('2026-03-03T13:00:00Z'))
    expect(posts).toHaveLength(0)
  })

  it('stops after the team answers and starts again when the requester writes', async () => {
    const request = newRequest('collection')
    recordHandoff({ requestId: request.id, title: 'Acervo', diagnosis: 'Fora do catálogo' })
    await flush()
    vi.setSystemTime(new Date('2026-03-02T15:00:00Z'))
    addMessage({
      requestId: request.id,
      text: 'Vou ver',
      voice: 'team',
      actorId: 'slack:NAT',
      origin: 'slack',
    })
    await runRulesTick(new Date('2026-03-04T13:00:00Z'))
    expect(posts).toHaveLength(0)
    vi.setSystemTime(new Date('2026-03-04T14:00:00Z'))
    addMessage({
      requestId: request.id,
      text: 'E aí?',
      voice: 'requester',
      actorId: 'slack:CS',
      origin: 'slack',
    })
    await runRulesTick(new Date('2026-03-04T16:00:00Z'))
    expect(posts).toHaveLength(0)
    await runRulesTick(new Date('2026-03-05T13:00:00Z'))
    expect(posts).toHaveLength(1)
  })
})
