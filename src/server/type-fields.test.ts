import { beforeEach, describe, expect, it } from 'vitest'
import { buildBriefing } from '../agents/briefing.js'
import { loadConfig } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, defaultSettings, fixedTitleOf, getBoardOrThrow, updateBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { listRows, shownColumns, writeList } from '../domain/field-rules.js'
import { createSession, upsertSlackPerson } from '../domain/people.js'
import { createRequest, getRequestOrThrow } from '../domain/requests.js'
import type { BoardSettings, Request } from '../domain/types.js'
import { requestCard } from '../slack/card.js'
import { setSlackDirectory } from '../slack/directory.js'
import { setSlackFileStore } from '../slack/files.js'
import { apiRoutes } from './api.js'
import { boardSettingsSchema } from './schemas.js'

const TEAM = 'slack:U1'
const ASKER = 'slack:U2'
const ana = { name: 'Ana Silva', email: 'ana@example.com' }
const bia = { name: 'Bia Souza', email: 'bia@example.com' }

const settings: BoardSettings = {
  ...defaultSettings(),
  access: { members: [TEAM] },
  types: [
    {
      key: 'access',
      label: 'Access',
      color: '#5B7FD6',
      fixedTitle: 'Access for guests: {requester}',
      note: 'The team tells you when it is ready.',
      hideDescription: true,
    },
    { key: 'question', label: 'Question', color: '#6E8FA8' },
  ],
  fields: [
    {
      key: 'action',
      label: 'What you need',
      kind: 'select',
      required: true,
      types: ['access'],
      options: [
        { value: 'add', label: 'Add' },
        { value: 'swap', label: 'Swap' },
        { value: 'remove', label: 'Remove' },
      ],
    },
    {
      key: 'guests',
      label: 'Guests',
      kind: 'list',
      required: true,
      types: ['access'],
      when: { field: 'action', values: ['add', 'swap'] },
      list: {
        max: 5,
        columns: [
          { key: 'name', label: 'Name', kind: 'text', required: true },
          { key: 'email', label: 'Email', kind: 'email', required: true },
        ],
      },
    },
    {
      key: 'leaving',
      label: 'Leaving',
      kind: 'list',
      required: true,
      types: ['access'],
      when: { field: 'action', values: ['swap', 'remove'] },
      list: { max: 5, columns: [{ key: 'email', label: 'Email', kind: 'email', required: true }] },
    },
    { key: 'needed_by', label: 'Needed by', kind: 'date', types: ['question'] },
  ],
  rotation: [{ personId: TEAM }],
}

let sessions: Record<string, string>

function call(path: string, as: string, init: { method?: string; body?: unknown } = {}) {
  return apiRoutes(loadConfig()).request(path, {
    method: init.method ?? 'GET',
    headers: { cookie: `propolis_session=${sessions[as]}`, 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

const open = (body: Record<string, unknown>) =>
  call('/requests', ASKER, { method: 'POST', body: { boardId: 'people', ...body } })

async function issuesOf(response: Response): Promise<string[]> {
  expect(response.status).toBe(400)
  return ((await response.json()) as { issues: string[] }).issues
}

describe('fields that belong to a request type', () => {
  beforeEach(() => {
    setSlackDirectory(undefined)
    setSlackFileStore(undefined)
    openTestDatabase()
    clearRequestEventListeners()
    sessions = {}
    for (const slackUserId of ['U1', 'U2']) {
      const person = upsertSlackPerson({ slackUserId, name: slackUserId })
      sessions[person.id] = createSession(person.id)
    }
    createBoard({ id: 'people', name: 'People', prefix: 'GEN-', settings })
  })

  it('opens the request with the fixed title and one item per guest', async () => {
    const guests = writeList([ana, bia])
    const response = await open({ type: 'access', title: 'For Ana Silva', fields: { action: 'add', guests } })
    expect(response.status).toBe(201)
    const created = (await response.json()) as Request
    expect(created).toMatchObject({
      title: 'Access for guests: U2',
      summary: 'Access for guests: U2',
      fields: { action: 'add', guests },
    })
  })

  it('leaves the end of the fixed title clean without a name', () => {
    const board = getBoardOrThrow('people')
    expect(fixedTitleOf(board, 'access')).toBe('Access for guests')
    expect(fixedTitleOf(board, 'question')).toBeUndefined()
  })

  it('asks for what the answer needs and nothing else', async () => {
    expect(await issuesOf(await open({ type: 'access' }))).toEqual(['fields.action: required'])
    expect(await issuesOf(await open({ type: 'access', fields: { action: 'swap' } }))).toEqual([
      'fields.guests: required',
      'fields.leaving: required',
    ])
    const leaving = writeList([{ email: ana.email }])
    expect((await open({ type: 'access', fields: { action: 'remove', leaving } })).status).toBe(201)
    expect((await open({ type: 'question', title: 'Where is it?' })).status).toBe(201)
  })

  it('refuses a field of another type, a broken list and more items than the board takes', async () => {
    const guests = writeList([ana])
    expect(await issuesOf(await open({ type: 'question', title: 'Hi', fields: { guests } }))).toEqual([
      'fields.guests: does not apply to this request',
    ])
    const send = async (value: string) =>
      issuesOf(await open({ type: 'access', fields: { action: 'add', guests: value } }))
    expect(await send('Ana')).toEqual([
      'fields.guests: must be a JSON array of objects with the columns of the field',
    ])
    expect(await send(writeList([{ name: 'Ana', email: 'ana@' }]))).toEqual([
      'fields.guests[0].email: must be an email address',
    ])
    expect(await send(writeList(Array.from({ length: 6 }, () => ana)))).toEqual([
      'fields.guests: too many items',
    ])
  })

  it('still asks for a title on the other types', async () => {
    expect(await issuesOf(await open({ type: 'question' }))).toEqual(['title: required'])
  })

  it('lets a member correct the list and nobody else', async () => {
    const guests = writeList([ana])
    const created = (await (
      await open({ type: 'access', fields: { action: 'add', guests } })
    ).json()) as Request
    const fixed = writeList([bia])
    const patch = (as: string, value: string) =>
      call(`/requests/${created.id}`, as, { method: 'PATCH', body: { fields: { guests: value } } })
    expect((await patch(ASKER, fixed)).status).toBe(403)
    expect((await patch(TEAM, 'Bia')).status).toBe(400)
    expect((await patch(TEAM, fixed)).status).toBe(200)
    expect(getRequestOrThrow(created.id).fields.guests).toBe(fixed)
  })

  it('never sends the content of a list to Slack', () => {
    const request = createRequest({
      boardId: 'people',
      title: 'ignored',
      type: 'access',
      fields: { action: 'add', guests: writeList([ana, bia]) },
      requesterId: ASKER,
    })
    const card = JSON.stringify(
      requestCard(
        {
          request,
          board: getBoardOrThrow('people'),
          messages: { requester: 'By', type: 'Type', open: 'Open', replyHint: '', imagesInThread: '' },
          baseUrl: 'https://board.example.com',
          people: [],
          personById: () => undefined,
        },
        { images: [] },
      ),
    )
    expect(card).toContain('*Guests*\\n2')
    for (const hidden of [ana.name, ana.email, bia.name, bia.email]) expect(card).not.toContain(hidden)
  })

  it('shows the guide of a column to the team only, and never sends it to Slack', async () => {
    const age = {
      key: 'age',
      label: 'Age',
      kind: 'select' as const,
      options: [
        { value: 'child', label: '6 to 10' },
        { value: 'adult', label: '18 or more' },
      ],
      guide: { label: 'Suggested class', values: { child: 'Year 1', adult: 'Teachers' } },
    }
    const field = {
      key: 'people',
      label: 'People',
      kind: 'list' as const,
      types: ['question'],
      list: { columns: [{ key: 'name', label: 'Name', kind: 'text' as const }, age] },
    }
    const guided = { ...settings, fields: [...settings.fields, field] }
    updateBoard('people', { settings: guided })
    expect(await (await call('/boards/people', TEAM)).text()).toContain('Suggested class')
    for (const path of ['/boards/people', '/boards']) {
      const seen = await (await call(path, ASKER)).text()
      expect(seen).toContain('6 to 10')
      expect(seen).not.toContain('Suggested class')
      expect(seen).not.toContain('Year 1')
    }
    const people = [{ name: 'Ana', age: 'child' }]
    expect(shownColumns(field).map((column) => column.label)).toEqual(['Name', 'Age', 'Suggested class'])
    expect(listRows(field, people)).toBe('Ana\t6 to 10\tYear 1')
    const request = createRequest({
      boardId: 'people',
      title: 'Hi',
      type: 'question',
      fields: { people: writeList(people) },
      requesterId: ASKER,
    })
    const card = JSON.stringify(
      requestCard(
        {
          request,
          board: getBoardOrThrow('people'),
          messages: { requester: 'By', type: 'Type', open: 'Open', replyHint: '', imagesInThread: '' },
          baseUrl: 'https://board.example.com',
          people: [],
          personById: () => undefined,
        },
        { images: [] },
      ),
    )
    expect(card).not.toMatch(/Ana|6 to 10|Year 1|Suggested class/)
    const broken = structuredClone(guided)
    const last = broken.fields.at(-1)?.list?.columns.at(-1)
    if (last?.guide) last.guide.values = { unknown: 'Year 2' }
    expect(boardSettingsSchema.safeParse(guided).success).toBe(true)
    expect(boardSettingsSchema.safeParse(broken).success).toBe(false)
  })

  it('shows the list to the board agent one item per line', () => {
    const request = createRequest({
      boardId: 'people',
      title: 'ignored',
      type: 'access',
      fields: { action: 'add', guests: writeList([ana, bia]) },
      requesterId: ASKER,
    })
    const briefing = buildBriefing({ name: 'request.created', request })
    expect(briefing).toContain(
      '- Guests:\n  1. Name: Ana Silva; Email: ana@example.com\n  2. Name: Bia Souza; Email: bia@example.com',
    )
  })

  it('a board without these settings works as before', async () => {
    updateBoard('people', {
      settings: { ...settings, types: [], fields: [{ key: 'notes', label: 'Notes', kind: 'text' }] },
    })
    const response = await open({ title: 'Plain', fields: { notes: 'x' } })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ title: 'Plain', fields: { notes: 'x' } })
    expect(await issuesOf(await open({ title: 'Plain', fields: { notes: 'x'.repeat(2001) } }))).toEqual([
      'fields.notes: must have at most 2000 characters',
    ])
  })

  it('checks the settings of the fields', () => {
    const issues = (fields: BoardSettings['fields']) => {
      const result = boardSettingsSchema.safeParse({ ...settings, fields })
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))
    }
    const [action, guests] = settings.fields as [BoardSettings['fields'][0], BoardSettings['fields'][0]]
    expect(issues(settings.fields)).toEqual([])
    expect(issues([{ ...guests, when: undefined, list: undefined }])).toEqual(['fields.0.list'])
    expect(issues([{ ...action, list: guests.list }])).toEqual(['fields.0.list'])
    expect(issues([guests])).toEqual(['fields.0.when.field'])
    expect(issues([action, { ...guests, when: { field: 'action', values: ['nope'] } }])).toEqual([
      'fields.1.when.values',
    ])
  })
})
