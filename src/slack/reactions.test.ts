import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createSession, upsertSlackPerson } from '../domain/people.js'
import { addInternalNote, addMessage, createRequest } from '../domain/requests.js'
import { apiRoutes } from '../server/api.js'
import type { SlackApi, ThreadReactions } from './api.js'
import { setSlackFileStore } from './files.js'
import { createSlackReactions, type ReactionView, setSlackReactions } from './reactions.js'

const thread = vi.fn<() => Promise<ThreadReactions[]>>()
const setReaction = vi.fn(async () => {})
let requestId: string
let messageId: number
let ana: string
let bruno: string

function call(path: string, as: string, body?: unknown) {
  return apiRoutes(loadConfig()).request(path, {
    method: body ? 'POST' : 'GET',
    headers: { cookie: `propolis_session=${as}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const read = async (response: Response | Promise<Response>) =>
  (await (await response).json()) as Record<string, ReactionView[]>

describe('reactions', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    thread.mockReset().mockResolvedValue([])
    setReaction.mockClear()
    const first = upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva' })
    const second = upsertSlackPerson({ slackUserId: 'U2', name: 'Bruno Costa' })
    ana = createSession(first.id)
    bruno = createSession(second.id)
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
    requestId = createRequest({
      boardId: 'tech',
      title: 'A',
      requesterId: first.id,
      origin: 'slack',
      slack: { channel: 'C1', threadTs: '1.0', source: 'channel' },
    }).id
    messageId = addMessage({
      requestId,
      text: 'done',
      voice: 'team',
      actorId: second.id,
      origin: 'slack',
      slackTs: '1.1',
      attachments: [{ name: 'a.png', url: 'https://files.slack.com/a', mimetype: 'image/png' }],
    })?.id as number
    setSlackReactions(
      createSlackReactions({
        botUserId: async () => 'UBOT',
        threadReactions: thread,
        setReaction,
      } as unknown as SlackApi),
    )
  })

  it('shows who reacted in the thread, the opening message included', async () => {
    thread.mockResolvedValue([
      { ts: '1.0', reactions: [{ name: 'eyes', users: ['U2'] }] },
      { ts: '1.1', reactions: [{ name: '+1', users: ['U1', 'UBOT'] }] },
    ])
    const views = Object.values(await read(call(`/requests/${requestId}/reactions`, ana)))
    expect(views.map(([view]) => [view?.name, view?.people.map((person) => person.name)])).toEqual([
      ['eyes', ['Bruno Costa']],
      ['+1', ['Ana Silva', 'Propolis']],
    ])
  })

  it('sends one reaction to Slack for everyone on the board and removes it with the last person', async () => {
    const path = `/requests/${requestId}/messages/${messageId}/reactions`
    await call(path, ana, { name: 'tada', on: true })
    thread.mockResolvedValue([{ ts: '1.1', reactions: [{ name: 'tada', users: ['UBOT'] }] }])
    const both = await read(call(path, bruno, { name: 'tada', on: true }))
    expect(both[messageId]).toMatchObject([
      { name: 'tada', mine: true, people: [{ name: 'Ana Silva' }, { name: 'Bruno Costa' }] },
    ])
    expect(setReaction).toHaveBeenCalledTimes(1)
    await call(path, ana, { name: 'tada', on: false })
    expect(setReaction).toHaveBeenCalledTimes(1)
    await call(path, bruno, { name: 'tada', on: false })
    expect(setReaction).toHaveBeenLastCalledWith({ channel: 'C1', ts: '1.1', name: 'tada', on: false })
  })

  it('refuses notes, odd names and messages of another request', async () => {
    const note = addInternalNote(requestId, 'x')?.id
    const other = createRequest({ boardId: 'tech', title: 'B', requesterId: 'slack:U1' }).id
    const body = { name: 'eyes', on: true }
    expect((await call(`/requests/${requestId}/messages/${note}/reactions`, ana, body)).status).toBe(404)
    expect((await call(`/requests/${other}/messages/${messageId}/reactions`, ana, body)).status).toBe(404)
    const odd = { name: 'a b', on: true }
    expect((await call(`/requests/${requestId}/messages/${messageId}/reactions`, ana, odd)).status).toBe(400)
  })

  it('still answers when Slack does not', async () => {
    thread.mockRejectedValue(new Error('missing_scope'))
    const silent = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await call(`/requests/${requestId}/reactions`, ana)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({})
    silent.mockRestore()
  })

  it('serves the image of a message and only from its own request', async () => {
    setSlackFileStore({ upload: async () => [], download: async () => new Uint8Array([1, 2]) })
    const image = await call(`/requests/${requestId}/messages/${messageId}/attachments/0`, ana)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect((await call(`/requests/${requestId}/messages/${messageId}/attachments/9`, ana)).status).toBe(404)
    setSlackFileStore(undefined)
  })
})
