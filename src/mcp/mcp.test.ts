import { beforeEach, describe, expect, it } from 'vitest'
import { issueApiToken } from '../domain/api-tokens.js'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createRequest, getRequestOrThrow, listActivities } from '../domain/requests.js'
import { mcpRoutes } from './routes.js'

let nextId = 1

async function call(token: string | undefined, method: string, params: Record<string, unknown> = {}) {
  const app = mcpRoutes({} as never)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (token) headers.authorization = `Bearer ${token}`
  const response = await app.request('/', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  return response
}

async function tool(token: string, name: string, args: Record<string, unknown>) {
  const response = await call(token, 'tools/call', { name, arguments: args })
  const body = (await response.json()) as {
    result?: { content: { text: string }[]; isError?: boolean }
    error?: { message: string }
  }
  const text = body.result?.content[0]?.text ?? body.error?.message ?? ''
  return { isError: Boolean(body.result?.isError || body.error), text }
}

describe('mcp server', () => {
  let token: string
  let scoped: string

  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: {
        ...defaultSettings(),
        fields: [
          {
            key: 'product',
            label: 'Product',
            kind: 'select',
            options: [
              { value: 'web', label: 'Web' },
              { value: 'mobile', label: 'Mobile' },
            ],
          },
        ],
      },
    })
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-' })
    token = issueApiToken({ name: 'helper' }).token
    scoped = issueApiToken({ name: 'tech-only', boardId: 'tech' }).token
  })

  it('rejects requests without a valid token', async () => {
    expect((await call(undefined, 'tools/list')).status).toBe(401)
    expect((await call('ppt_wrong', 'tools/list')).status).toBe(401)
  })

  it('lists the tools', async () => {
    const response = await call(token, 'tools/list')
    const body = (await response.json()) as { result: { tools: { name: string }[] } }
    expect(body.result.tools.map((item) => item.name).sort()).toEqual([
      'assign_request',
      'comment_request',
      'create_request',
      'get_request',
      'handoff_request',
      'list_requests',
      'update_request_status',
    ])
  })

  it('creates, comments, assigns, hands off and closes a request', async () => {
    const created = await tool(token, 'create_request', {
      board: 'REQ-',
      title: 'Export is empty',
      type: 'bug',
      fields: { product: 'web' },
      requester_slack_id: 'U1',
    })
    expect(created.isError).toBe(false)
    const id = (JSON.parse(created.text) as { id: string }).id
    expect(getRequestOrThrow(id).requesterId).toBe('slack:U1')

    await tool(token, 'comment_request', { id, text: 'Looking into it' })
    await tool(token, 'comment_request', { id, text: 'Private note', internal: true })
    await tool(token, 'assign_request', { id, owner_slack_id: 'U9' })
    await tool(token, 'handoff_request', { id, title: 'Fix export', diagnosis: 'Missing filter' })
    await tool(token, 'update_request_status', { id, stage: 'done', resolution: 'resolved' })

    const request = getRequestOrThrow(id)
    expect(request.ownerId).toBe('slack:U9')
    expect(request.stage).toBe('done')
    const kinds = listActivities(id).map((activity) => activity.kind)
    expect(kinds).toEqual([
      'created',
      'message',
      'internal_note',
      'owner_changed',
      'handoff',
      'stage_changed',
    ])
    const message = listActivities(id).find((activity) => activity.kind === 'message')
    expect(message?.voice).toBe('agent')
    expect(message?.origin).toBe('api')

    const read = await tool(token, 'get_request', { id })
    const parsed = JSON.parse(read.text) as { activities: unknown[] }
    expect(parsed.activities).toHaveLength(6)
  })

  it('validates type and field values', async () => {
    const badType = await tool(token, 'create_request', { board: 'tech', title: 'x', type: 'nope' })
    expect(badType.isError).toBe(true)
    expect(badType.text).toContain('Allowed')
    const badField = await tool(token, 'create_request', {
      board: 'tech',
      title: 'x',
      fields: { product: 'desktop' },
    })
    expect(badField.isError).toBe(true)
  })

  it('limits a board token to its board', async () => {
    const other = createRequest({ boardId: 'it', title: 'Laptop', requesterId: 'slack:U2' })
    expect((await tool(scoped, 'get_request', { id: other.id })).isError).toBe(true)
    expect((await tool(scoped, 'create_request', { board: 'it', title: 'x' })).isError).toBe(true)
    const own = await tool(scoped, 'create_request', { board: 'tech', title: 'ok' })
    expect(own.isError).toBe(false)
    const listed = JSON.parse((await tool(scoped, 'list_requests', {})).text) as { count: number }
    expect(listed.count).toBe(1)
  })

  it('lists with filters', async () => {
    createRequest({ boardId: 'tech', title: 'A', requesterId: 'slack:U1' })
    const second = createRequest({ boardId: 'tech', title: 'B', requesterId: 'slack:U1' })
    await tool(token, 'update_request_status', { id: second.id, stage: 'done' })
    const open = JSON.parse((await tool(token, 'list_requests', { board: 'tech', open: true })).text) as {
      count: number
    }
    expect(open.count).toBe(1)
  })

  it('rejects a resolution outside done', async () => {
    const request = createRequest({ boardId: 'tech', title: 'A', requesterId: 'slack:U1' })
    const result = await tool(token, 'update_request_status', {
      id: request.id,
      stage: 'doing',
      resolution: 'resolved',
    })
    expect(result.isError).toBe(true)
  })
})
