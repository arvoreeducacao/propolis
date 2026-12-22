import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard, getBoard, updateBoard } from '../domain/boards.js'
import { getPerson, upsertSlackPerson } from '../domain/people.js'
import { getRequest, listRequests } from '../domain/requests.js'
import type { PostInput, SlackApi, SlackView } from './api.js'
import { messagesFor } from './messages.js'
import { BOARD_ACTION, createShortcuts, formBoards, MODAL_CALLBACK, type ViewState } from './shortcuts.js'

type Block = {
  block_id?: string
  optional?: boolean
  element?: {
    type: string
    action_id?: string
    initial_value?: string
    options?: { value: string }[]
  }
}

function fakeApi() {
  const posts: PostInput[] = []
  const opened: SlackView[] = []
  const updated: { viewId: string; view: SlackView; hash?: string }[] = []
  const api: SlackApi = {
    async postMessage(input) {
      posts.push(input)
      return `9000.${posts.length}`
    },
    async openDirectMessage(userId) {
      return `D-${userId}`
    },
    async fetchProfile(userId) {
      return { name: `User ${userId}` }
    },
    async openView(_triggerId, view) {
      opened.push(view)
    },
    async updateView(viewId, view, hash) {
      updated.push({ viewId, view, hash })
    },
    async permalink(channel, ts) {
      return `https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}`
    },
    async downloadFile() {
      return undefined
    },
    async uploadFiles() {
      return []
    },
  }
  return { api, posts, opened, updated }
}

function blocksOf(view: SlackView | undefined): Block[] {
  return ((view?.blocks as Block[] | undefined) ?? []).filter(Boolean)
}

function blockIds(view: SlackView | undefined): (string | undefined)[] {
  return blocksOf(view).map((block) => block.block_id)
}

function submitted(view: SlackView, values: ViewState) {
  return { private_metadata: view.private_metadata as string, state: { values } }
}

const settings = {
  inputs: { slackChannelId: 'C0000000001', form: true },
  types: [
    { key: 'bug', label: 'Bug', color: '#D65A44' },
    { key: 'question', label: 'Question', color: '#5B7FD6' },
  ],
  fields: [
    {
      key: 'product',
      label: 'Product',
      kind: 'select',
      required: true,
      options: [
        { value: 'web', label: 'Web app' },
        { value: 'mobile', label: 'Mobile app' },
      ],
    },
    { key: 'customer', label: 'Customer', kind: 'text' },
    { key: 'contact', label: 'Contact', kind: 'person' },
    { key: 'proof', label: 'Proof', kind: 'file' },
  ],
  rotation: [],
  rules: {},
}

describe('slack shortcuts', () => {
  beforeEach(() => {
    openTestDatabase()
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-', settings: settings as never })
  })

  function setup() {
    const fake = fakeApi()
    const shortcuts = createShortcuts({
      api: fake.api,
      baseUrl: 'https://propolis.example.com/',
      messages: messagesFor('en'),
      ensurePerson: async (slackUserId) => upsertSlackPerson({ slackUserId, name: `User ${slackUserId}` }).id,
      plainText: async (text) => text.replace(/<@([A-Z0-9]+)>/g, '@$1'),
    })
    return { shortcuts, ...fake }
  }

  it('opens a modal with the title, the board types, its fields and the description', async () => {
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const view = opened[0]
    expect(view?.callback_id).toBe(MODAL_CALLBACK)
    expect(blockIds(view)).toEqual([
      'title',
      'type',
      'field:product',
      'field:customer',
      'field:contact',
      'description',
    ])
    const blocks = blocksOf(view)
    expect(blocks[1]?.element?.options?.map((item) => item.value)).toEqual(['bug', 'question'])
    expect(blocks[2]?.optional).toBe(false)
    expect(blocks[4]?.element?.type).toBe('users_select')
    expect(JSON.parse(view?.private_metadata as string)).toEqual({ boardId: 'tech' })
  })

  it('keeps lists, conditional fields and the types that need them out of the modal', async () => {
    const guests = {
      key: 'guests',
      label: 'Guests',
      kind: 'list',
      required: true,
      types: ['access'],
      list: { columns: [{ key: 'name', label: 'Name', kind: 'text' }] },
    }
    const access = { key: 'access', label: 'Access', color: '#4C956C' }
    const where = { key: 'where', label: 'Where', kind: 'text', when: { field: 'product', values: ['web'] } }
    updateBoard('tech', {
      settings: {
        ...settings,
        types: [...settings.types, access],
        fields: [...settings.fields, guests, where],
      } as never,
    })
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const blocks = blocksOf(opened[0])
    expect(blocks.map((block) => block.block_id)).not.toContain('field:guests')
    expect(blocks.map((block) => block.block_id)).not.toContain('field:where')
    expect(blocks[1]?.element?.options?.map((item) => item.value)).toEqual(['bug', 'question'])
    const result = await shortcuts.submit({
      userId: 'U0000000002',
      view: submitted(opened[0] as SlackView, {
        title: { value: { value: 'Access please' } },
        type: { value: { selected_option: { value: 'access' } } },
        'field:product': { value: { selected_option: { value: 'web' } } },
      }),
    })
    expect(result.errors).toBeUndefined()
    expect(result.request?.type).toBeUndefined()
  })

  it('leaves out a board that requires a list from everyone', async () => {
    updateBoard('tech', {
      settings: {
        ...settings,
        fields: [
          {
            key: 'guests',
            label: 'Guests',
            kind: 'list',
            required: true,
            list: { columns: [{ key: 'name', label: 'Name', kind: 'text' }] },
          },
        ],
      } as never,
    })
    expect(formBoards()).toEqual([])
  })

  it('adds a board choice when more than one board takes the form, and skips boards without it', async () => {
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-', settings: { ...settings, fields: [] } as never })
    createBoard({
      id: 'closed',
      name: 'Closed',
      prefix: 'CL-',
      settings: { ...settings, inputs: { form: false } } as never,
    })
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const board = blocksOf(opened[0])[0]
    expect(board?.block_id).toBe('board')
    expect(board?.element?.action_id).toBe(BOARD_ACTION)
    expect(board?.element?.options?.map((item) => item.value)).toEqual(['tech', 'it'])
  })

  it('keeps a restricted board out of the shortcut, even when a modal names it', async () => {
    createBoard({
      id: 'people',
      name: 'People',
      prefix: 'GEN-',
      settings: { ...settings, fields: [], access: { members: ['slack:U1'] } } as never,
    })
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    expect(blockIds(opened[0])).not.toContain('board')
    const result = await shortcuts.submit({
      userId: 'U2',
      view: { private_metadata: JSON.stringify({ boardId: 'people' }), state: { values: {} } },
    })
    expect(result.request).toBeUndefined()
    expect(result.errors).toBeDefined()
  })

  it('opens the form of the board of the channel where the command was typed, with the text as title', async () => {
    createBoard({
      id: 'it',
      name: 'IT',
      prefix: 'IT-',
      settings: { ...settings, inputs: { slackChannelId: 'C0000000002', form: true }, fields: [] } as never,
    })
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1', channel: 'C0000000002', text: '  VPN is down  ' })
    await shortcuts.openGlobal({ triggerId: 'trigger-2', channel: 'C0000000999', text: '' })
    expect(JSON.parse(opened[0]?.private_metadata as string)).toEqual({ boardId: 'it' })
    expect(blocksOf(opened[0]).find((block) => block.block_id === 'title')?.element?.initial_value).toBe(
      'VPN is down',
    )
    expect(JSON.parse(opened[1]?.private_metadata as string)).toEqual({ boardId: 'tech' })
    expect(
      blocksOf(opened[1]).find((block) => block.block_id === 'title')?.element?.initial_value,
    ).toBeUndefined()
  })

  it('prefills the modal from a message with its text and link, and keeps the author as requester', async () => {
    const { shortcuts, opened, posts } = setup()
    await shortcuts.openFromMessage({
      triggerId: 'trigger-1',
      message: {
        channel: 'C0000000777',
        ts: '200.5',
        text: 'Export fails above 5,000 rows\nIt started after the last release, cc <@U0000000003>',
        user: 'U0000000002',
      },
    })
    const view = opened[0] as SlackView
    const blocks = blocksOf(view)
    expect(blocks.find((block) => block.block_id === 'title')?.element?.initial_value).toBe(
      'Export fails above 5,000 rows',
    )
    const description = blocks.find((block) => block.block_id === 'description')?.element?.initial_value
    expect(description).toContain('cc @U0000000003')
    expect(description).toContain('https://example.slack.com/archives/C0000000777/p2005')

    const result = await shortcuts.submit({
      userId: 'U0000000009',
      view: submitted(view, {
        title: { value: { value: 'Export fails above 5,000 rows' } },
        'field:product': { value: { selected_option: { value: 'web' } } },
        description: { value: { value: description ?? '' } },
      }),
    })
    await result.after?.()
    expect(result.request?.requesterId).toBe('slack:U0000000002')
    expect(posts.map((post) => post.channel)).toEqual(['D-U0000000009', 'C0000000777'])
    expect(posts[1]?.threadTs).toBe('200.5')
  })

  it('creates the request from the submission and tells the person with a link', async () => {
    const { shortcuts, opened, posts } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const result = await shortcuts.submit({
      userId: 'U0000000001',
      view: submitted(opened[0] as SlackView, {
        title: { value: { value: '  Cannot reset password  ' } },
        type: { value: { selected_option: { value: 'bug' } } },
        'field:product': { value: { selected_option: { value: 'mobile' } } },
        'field:customer': { value: { value: 'North school' } },
        'field:contact': { value: { selected_user: 'U0000000004' } },
        description: { value: { value: 'The link opens the web login.' } },
      }),
    })
    expect(result.errors).toBeUndefined()
    const request = getRequest(result.request?.id as string)
    expect(request).toMatchObject({
      boardId: 'tech',
      title: 'Cannot reset password',
      type: 'bug',
      description: 'The link opens the web login.',
      requesterId: 'slack:U0000000001',
      fields: { product: 'mobile', customer: 'North school', contact: 'slack:U0000000004' },
    })
    expect(getPerson('slack:U0000000004')?.name).toBe('User U0000000004')
    await result.after?.()
    expect(posts).toHaveLength(1)
    expect(posts[0]?.channel).toBe('D-U0000000001')
    expect(posts[0]?.text).toContain('https://propolis.example.com/r/REQ-1')
  })

  it('returns errors for an empty title and a missing required field and creates nothing', async () => {
    const { shortcuts, opened, posts } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const result = await shortcuts.submit({
      userId: 'U0000000001',
      view: submitted(opened[0] as SlackView, { title: { value: { value: '   ' } } }),
    })
    expect(result.errors).toEqual({ title: 'Fill in this field.', 'field:product': 'Fill in this field.' })
    expect(result.request).toBeUndefined()
    expect(listRequests({})).toHaveLength(0)
    expect(posts).toHaveLength(0)
  })

  it('refuses a submission for a board that turned the form off', async () => {
    const { shortcuts, opened } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    const board = getBoard('tech')
    if (board)
      updateBoard('tech', {
        settings: { ...board.settings, inputs: { ...board.settings.inputs, form: false } },
      })
    const result = await shortcuts.submit({
      userId: 'U0000000001',
      view: submitted(opened[0] as SlackView, {
        title: { value: { value: 'Anything' } },
        'field:product': { value: { selected_option: { value: 'web' } } },
      }),
    })
    expect(result.errors?.title).toBe('This board no longer takes requests from the form.')
    expect(listRequests({})).toHaveLength(0)
  })

  it('rebuilds the modal for the chosen board and keeps what was typed', async () => {
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-', settings: { ...settings, fields: [] } as never })
    const { shortcuts, opened, updated } = setup()
    await shortcuts.openGlobal({ triggerId: 'trigger-1' })
    await shortcuts.changeBoard({
      viewId: 'V1',
      hash: 'h1',
      boardId: 'it',
      view: submitted(opened[0] as SlackView, {
        title: { value: { value: 'Laptop will not boot' } },
        description: { value: { value: 'Since Monday.' } },
      }),
    })
    const next = updated[0]
    expect(next?.viewId).toBe('V1')
    expect(next?.hash).toBe('h1')
    expect(blockIds(next?.view)).toEqual(['board', 'title', 'type', 'description'])
    const blocks = blocksOf(next?.view)
    expect(blocks[1]?.element?.initial_value).toBe('Laptop will not boot')
    expect(blocks[3]?.element?.initial_value).toBe('Since Monday.')
    expect(JSON.parse(next?.view.private_metadata as string).boardId).toBe('it')
  })
})
