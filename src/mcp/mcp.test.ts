import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { database } from '../db/database.js'
import { openTestDatabase } from '../db/test-database.js'
import { issueApiToken } from '../domain/api-tokens.js'
import { createBoard, defaultSettings } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { upsertSlackPerson } from '../domain/people.js'
import { assignOwner, createRequest, getRequestOrThrow, listActivities } from '../domain/requests.js'
import { type ApprovalNotice, setNotifier } from '../notify.js'
import { awaitsValidation } from '../rules/marks.js'
import { type SlackDirectory, setSlackDirectory } from '../slack/directory.js'
import type { WriteProposal } from '../writes/proposals.js'
import { mcpRoutes } from './routes.js'

let nextId = 1

async function call(
  token: string | undefined,
  method: string,
  params: Record<string, unknown> = {},
  extra: Record<string, string> = {},
) {
  const app = mcpRoutes({} as never)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  }
  if (token) headers.authorization = `Bearer ${token}`
  const response = await app.request('/', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  return response
}

async function tool(
  token: string,
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, string> = {},
) {
  const response = await call(token, 'tools/call', { name, arguments: args }, extra)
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
    openTestDatabase()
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

  it('searches records only on a record field of the board', async () => {
    const other = await tool(scoped, 'find_records', { board: 'tech', field: 'product', query: 'web' })
    expect(other).toEqual({ isError: true, text: expect.stringContaining('"product" is not a record field') })
    const foreign = await tool(scoped, 'find_records', { board: 'it', field: 'product', query: 'web' })
    expect(foreign.text).toContain('this token cannot access that board')
  })

  it('finds people by Slack id and by email, in the directory first and then among the known people', async () => {
    upsertSlackPerson({ slackUserId: 'U7', name: 'Rowan Ito', email: 'Rowan@northwind.test' })
    setSlackDirectory({
      members: async () => [{ slackUserId: 'U8', name: 'Noa Reyes', email: 'noa@northwind.test' }],
      knownMembers: () => [],
    } as unknown as SlackDirectory)
    try {
      const found = await tool(scoped, 'find_people', {
        slack_ids: ['U7', 'U8', 'U9'],
        emails: ['NOA@northwind.test', 'rowan@northwind.test', 'nobody@northwind.test'],
      })
      expect(JSON.parse(found.text)).toEqual({
        people: [
          { slack_id: 'U7', name: 'Rowan Ito', email: 'Rowan@northwind.test' },
          { slack_id: 'U8', name: 'Noa Reyes', email: 'noa@northwind.test' },
        ],
        missing: ['U9', 'nobody@northwind.test'],
      })
      expect(await tool(scoped, 'find_people', {})).toEqual({
        isError: true,
        text: 'send slack_ids or emails',
      })
    } finally {
      setSlackDirectory(undefined)
    }
  })

  it('finds past requests by words, without accents, and tells how many there are', async () => {
    createBoard({
      id: 'visits',
      name: 'Visits',
      prefix: 'VS-',
      settings: {
        ...defaultSettings(),
        fields: [
          {
            key: 'customer',
            label: 'Customer',
            kind: 'record',
            source: { url: 'http://crm.test/customers', idField: 'customer_id', fill: { group: 'group' } },
          },
          { key: 'group', label: 'Group', kind: 'text' },
          { key: 'customer_id', label: 'Customer id', kind: 'text' },
          { key: 'note', label: 'Note', kind: 'text' },
        ],
      },
    })
    const requesterId = upsertSlackPerson({ slackUserId: 'U7', name: 'Rowan Ito' }).id
    for (const [title, fields] of [
      ['Training', { customer: 'São José School', group: 'North', customer_id: 'ab-12' }],
      ['Visit to São José School', {}],
      ['Visit to Santa Rita School', { group: 'North', note: 'Asked about São José' }],
    ] as [string, Record<string, string>][])
      createRequest({ boardId: 'visits', title, fields, requesterId })
    const search = async (args: Record<string, unknown>) => {
      const body = JSON.parse((await tool(token, 'list_requests', { board: 'visits', ...args })).text)
      return { count: body.count, titles: body.requests.map((item: { title: string }) => item.title).sort() }
    }
    expect(await search({ query: 'sao jose' })).toEqual({
      count: 2,
      titles: ['Training', 'Visit to São José School'],
    })
    expect(await search({ query: 'NORTH school' })).toEqual({
      count: 2,
      titles: ['Training', 'Visit to Santa Rita School'],
    })
    expect(await search({ query: 'ab-12' })).toEqual({ count: 1, titles: ['Training'] })
    expect((await search({ query: 'school', limit: 1 })).count).toBe(3)
    expect((await search({ query: 'school', limit: 1 })).titles).toHaveLength(1)
    expect((await search({ query: 'nowhere' })).count).toBe(0)
    expect((await search({ query: '  ' })).count).toBe(3)
  })

  it('lists only the request tools to a token held by one board', async () => {
    const response = await call(scoped, 'tools/list')
    const body = (await response.json()) as { result: { tools: { name: string }[] } }
    expect(body.result.tools.map((item) => item.name).sort()).toEqual([
      'assign_request',
      'classify_request',
      'close_request',
      'comment_request',
      'create_request',
      'find_people',
      'find_records',
      'find_request_by_thread',
      'get_approval',
      'get_request',
      'handoff_request',
      'link_pull_request',
      'list_requests',
      'mark_duplicate',
      'propose_writes',
      'reply_to_request',
      'request_approval',
      'send_for_validation',
      'start_work',
      'update_request_status',
    ])
  })

  it('says which tools only read to a person, and keeps the list agents had reviewed as it was', async () => {
    const person = upsertSlackPerson({ slackUserId: 'U9', name: 'Bia', email: 'bia@example.com' })
    database()
      .prepare(
        'INSERT INTO oauth_tokens (id, token_hash, person_id, client_name, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        'oauth-1',
        createHash('sha256').update('person-token').digest('hex'),
        person.id,
        'client',
        new Date().toISOString(),
      )
    const readOnly = async (held: string) => {
      const body = (await (await call(held, 'tools/list')).json()) as {
        result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }
      }
      return body.result.tools
        .filter((item) => item.annotations?.readOnlyHint)
        .map((item) => item.name)
        .sort()
    }
    expect(await readOnly('person-token')).toEqual([
      'find_people',
      'find_records',
      'find_request_by_thread',
      'get_approval',
      'get_initiative',
      'get_request',
      'get_task',
      'list_initiatives',
      'list_milestones',
      'list_requests',
      'list_tasks',
    ])
    expect(await readOnly(token)).toEqual([])
    expect(await readOnly(scoped)).toEqual([])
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

  it('replies to the requester as the agent and refuses an empty reply or another board', async () => {
    const id = createRequest({ boardId: 'tech', title: 'Export is empty', requesterId: 'slack:U1' }).id
    const other = createRequest({ boardId: 'it', title: 'Laptop', requesterId: 'slack:U1' }).id
    const replied = await tool(scoped, 'reply_to_request', { id, text: '  **Fixed** the export.  ' })
    expect(replied.isError).toBe(false)
    expect(JSON.parse(replied.text)).toEqual({ id, replied: true })
    const messages = listActivities(id).filter((activity) => activity.kind === 'message')
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      voice: 'agent',
      origin: 'agent',
      data: { text: '**Fixed** the export.', attachments: [] },
    })
    expect(getRequestOrThrow(id).lastVoice).toBe('agent')
    expect((await tool(scoped, 'reply_to_request', { id, text: '   ' })).isError).toBe(true)
    expect((await tool(scoped, 'reply_to_request', { id: other, text: 'Hi' })).isError).toBe(true)
    expect(listActivities(other).filter((activity) => activity.kind === 'message')).toHaveLength(0)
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

  it('classifies a request with board values only', async () => {
    const created = await tool(token, 'create_request', { board: 'tech', title: 'Export fails' })
    const id = JSON.parse(created.text).id as string
    const classified = await tool(token, 'classify_request', {
      id,
      type: 'feedback',
      priority: 'high',
      fields: { product: 'web' },
    })
    expect(classified.isError).toBeFalsy()
    expect(JSON.parse(classified.text)).toMatchObject({
      type: 'feedback',
      priority: 'high',
      fields: { product: 'web' },
    })
    const again = await tool(token, 'classify_request', { id, fields: {} })
    expect(again.isError).toBe(true)
    const badType = await tool(token, 'classify_request', { id, type: 'nope' })
    expect(badType.text).toContain('Allowed')
    const badField = await tool(token, 'classify_request', { id, fields: { product: 'desktop' } })
    expect(badField.isError).toBe(true)
    const activities = (await tool(token, 'get_request', { id })).text
    expect(activities).toContain('fields_changed')
  })

  it('retitles a request whose title came from a form label', async () => {
    const created = await tool(token, 'create_request', { board: 'tech', title: 'Request title:' })
    const id = JSON.parse(created.text).id as string
    const retitled = await tool(token, 'classify_request', { id, title: '  Add the Fuvest books  ' })
    expect(retitled.isError).toBeFalsy()
    expect(JSON.parse(retitled.text)).toMatchObject({ title: 'Add the Fuvest books' })
    const blank = await tool(token, 'classify_request', { id, title: '   ' })
    expect(blank.isError).toBe(true)
    const long = await tool(token, 'classify_request', { id, title: 'x'.repeat(81) })
    expect(long.isError).toBe(true)
    expect(JSON.parse((await tool(token, 'get_request', { id })).text).title).toBe('Add the Fuvest books')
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

  it('finds the request of a Slack thread and keeps a board token on its board', async () => {
    const own = createRequest({
      boardId: 'tech',
      title: 'Video',
      requesterId: 'slack:U1',
      slack: { channel: 'C1', threadTs: '100.1', source: 'channel' },
    })
    createRequest({
      boardId: 'it',
      title: 'Laptop',
      requesterId: 'slack:U1',
      slack: { channel: 'C2', threadTs: '200.1', source: 'channel' },
    })
    const found = await tool(scoped, 'find_request_by_thread', { channel: 'C1', thread_ts: '100.1' })
    expect(JSON.parse(found.text)).toMatchObject({ id: own.id, stage: 'new' })
    expect(
      (await tool(scoped, 'find_request_by_thread', { channel: 'C2', thread_ts: '200.1' })).isError,
    ).toBe(true)
    const missing = await tool(token, 'find_request_by_thread', { channel: 'C1', thread_ts: '999.1' })
    expect(missing).toMatchObject({ isError: true })
    expect(missing.text).toContain('no request for thread')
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

  describe('service tokens and work tools', () => {
    const service = 'service-token-for-tests'
    const as = { 'x-propolis-actor-email': 'ana@example.com' }

    beforeEach(() => {
      process.env.MCP_SERVICE_TOKENS = `other, ${service}`
    })

    function newRequest(title = 'Report is blank') {
      return createRequest({ boardId: 'tech', title, requesterId: 'slack:U1', origin: 'api' })
    }

    it('accepts a service token and keeps rejecting unknown ones', async () => {
      expect((await call(service, 'tools/list')).status).toBe(200)
      expect((await call('not-listed', 'tools/list')).status).toBe(401)
    })

    it('starts work as the actor and refuses a request owned by someone else', async () => {
      const request = newRequest()
      const started = await tool(service, 'start_work', { id: request.id }, as)
      expect(started.isError).toBe(false)
      const after = getRequestOrThrow(request.id)
      expect(after.ownerId).toBe('email:ana@example.com')
      expect(after.stage).toBe('doing')
      const other = await tool(
        service,
        'start_work',
        { id: request.id },
        { 'x-pedidos-actor-email': 'bia@example.com' },
      )
      expect(other.isError).toBe(true)
    })

    it('needs an actor to start work', async () => {
      const result = await tool(service, 'start_work', { id: newRequest().id })
      expect(result.isError).toBe(true)
    })

    it('links a pull request once and tells the requester on the first link', async () => {
      const request = newRequest()
      const url = 'https://github.com/acme/app/pull/7'
      expect((await tool(service, 'link_pull_request', { id: request.id, url }, as)).isError).toBe(false)
      await tool(service, 'link_pull_request', { id: request.id, url }, as)
      const activities = listActivities(request.id)
      expect(activities.filter((item) => item.kind === 'pull_request')).toHaveLength(1)
      const messages = activities.filter((item) => item.kind === 'message')
      expect(messages).toHaveLength(1)
      expect(messages[0]?.voice).toBe('team')
      expect(getRequestOrThrow(request.id).stage).toBe('doing')
      expect(
        (await tool(service, 'link_pull_request', { id: request.id, url: 'https://example.com/x' }, as))
          .isError,
      ).toBe(true)
    })

    it('sends for validation and closes', async () => {
      const request = newRequest()
      await tool(service, 'send_for_validation', { id: request.id }, as)
      expect(getRequestOrThrow(request.id).stage).toBe('waiting_requester')
      expect(awaitsValidation(getRequestOrThrow(request.id))).toBe(true)
      await tool(service, 'close_request', { id: request.id }, as)
      const closed = getRequestOrThrow(request.id)
      expect(closed.stage).toBe('done')
      expect(closed.resolution).toBe('resolved')
    })

    it('marks a newer request as duplicate of an older open one', async () => {
      const older = newRequest('Login fails')
      const newer = newRequest('Cannot sign in')
      expect(
        (await tool(service, 'mark_duplicate', { id: older.id, canonical_id: newer.id }, as)).isError,
      ).toBe(true)
      expect(
        (await tool(service, 'mark_duplicate', { id: newer.id, canonical_id: older.id }, as)).isError,
      ).toBe(false)
      expect(getRequestOrThrow(newer.id).resolution).toBe('duplicate')
    })
  })

  describe('approvals', () => {
    let sent: { personId: string; notice: ApprovalNotice }[]

    beforeEach(() => {
      sent = []
      setNotifier({
        async sendDirectMessage() {},
        async postToRequestThread() {},
        async postToChannel() {
          return undefined
        },
        async threadLink() {
          return undefined
        },
        async sendApproval(personId, notice) {
          sent.push({ personId, notice })
          return true
        },
      })
      upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Owner' })
      createBoard({
        id: 'ops',
        name: 'Ops',
        prefix: 'OPS-',
        settings: { ...defaultSettings(), rotation: [{ personId: 'slack:U0000000010' }] },
      })
    })

    function opsRequest(ownerId?: string): string {
      const request = createRequest({ boardId: 'ops', title: 'Change data', requesterId: 'slack:U1' })
      if (ownerId) assignOwner({ requestId: request.id, ownerId })
      return request.id
    }

    it('sends the card only to the owner and reads the approval back', async () => {
      const id = opsRequest('slack:U0000000010')
      const asked = await tool(token, 'request_approval', {
        id,
        title: 'Change one row',
        text: 'Sets the name back on one record.',
        link_url: 'https://example.com/change/1',
        link_label: 'Change 1',
        subject: { change: 1, revision: 'abc', reviewed: true },
      })
      expect(asked.isError).toBe(false)
      const body = JSON.parse(asked.text) as Record<string, unknown>
      expect(body).toMatchObject({
        id,
        status: 'pending',
        approver: { name: 'Owner', slack_id: 'U0000000010' },
        notified: true,
      })
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({
        personId: 'slack:U0000000010',
        notice: { requestId: id, approvalId: body.approval_id, title: 'Change one row' },
      })

      const read = await tool(token, 'get_approval', { id, approval_id: body.approval_id })
      expect(JSON.parse(read.text)).toMatchObject({
        id,
        approval_id: body.approval_id,
        status: 'pending',
        title: 'Change one row',
        subject: { change: 1, revision: 'abc', reviewed: true },
        requested_by: 'helper',
        approver: { name: 'Owner', slack_id: 'U0000000010' },
        decided_by: null,
        decided_at: null,
      })
    })

    it('takes the owner from the rotation when the request has none, with the card as the only message', async () => {
      const id = opsRequest()
      const result = await tool(token, 'request_approval', { id, title: 't', text: 'x' })
      expect(result.isError).toBe(false)
      expect(JSON.parse(result.text)).toMatchObject({ approver: { slack_id: 'U0000000010' } })
      const kinds = listActivities(id).map((activity) => activity.kind)
      expect(kinds).toEqual(['created', 'owner_changed', 'approval_requested'])
      expect(listActivities(id)[1]?.data.reason).toBe('handoff')
      expect(sent).toHaveLength(1)
    })

    it('refuses a request whose owner is outside the board team', async () => {
      const result = await tool(token, 'request_approval', {
        id: opsRequest('slack:U1'),
        title: 't',
        text: 'x',
      })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/has no owner on the board team/)
      expect(sent).toHaveLength(0)
    })

    it('refuses a link that is not https and a subject that is too large', async () => {
      const id = opsRequest('slack:U0000000010')
      const link = await tool(token, 'request_approval', {
        id,
        title: 't',
        text: 'x',
        link_url: 'http://example.com/change',
      })
      expect(link.isError).toBe(true)
      const subject = await tool(token, 'request_approval', {
        id,
        title: 't',
        text: 'x',
        subject: { blob: 'x'.repeat(2100) },
      })
      expect(subject.isError).toBe(true)
      expect(sent).toHaveLength(0)
    })

    it('keeps a board token on its board and reports an unknown approval', async () => {
      const id = opsRequest('slack:U0000000010')
      expect((await tool(scoped, 'request_approval', { id, title: 't', text: 'x' })).isError).toBe(true)
      expect((await tool(token, 'get_approval', { id, approval_id: 'missing' })).isError).toBe(true)
    })
  })

  describe('writes', () => {
    const KEY_ENV = 'PROPOLIS_WRITES_MCP_KEY'
    let shown: WriteProposal[]

    beforeEach(() => {
      shown = []
      process.env.WRITES_ALLOWED_HOSTS = 'backend.test'
      process.env[KEY_ENV] = 'service-key'
      setNotifier({
        async sendDirectMessage() {},
        async postToRequestThread() {},
        async postToChannel() {
          return undefined
        },
        async threadLink() {
          return undefined
        },
        async showWriteProposal(proposal) {
          shown.push(proposal)
          return { channel: 'C0OMS', ts: '9.9' }
        },
      })
      createBoard({
        id: 'oms',
        name: 'OMS',
        prefix: 'OMS-',
        settings: {
          ...defaultSettings(),
          agent: {
            enabled: true,
            name: 'Orders agent',
            endpoint: 'http://agent.internal/v1',
            replyRules: { linkOrigins: ['https://app.example.com'], blockedPhrases: ['troquei'] },
          },
          writes: {
            enabled: true,
            name: 'Orders',
            baseUrl: 'http://backend.test:3001',
            pathPrefix: '/api/admin/orders/',
            keyEnv: KEY_ENV,
            keyHeader: 'x-service-key',
            actorEmailHeader: 'x-actor-email',
          },
        },
      })
    })

    afterEach(() => {
      delete process.env.WRITES_ALLOWED_HOSTS
      delete process.env[KEY_ENV]
    })

    function omsRequest(): string {
      return createRequest({
        boardId: 'oms',
        title: 'Swap the book',
        requesterId: 'slack:U1',
        slack: { channel: 'C0OMS', threadTs: '1.1', source: 'channel' },
      }).id
    }

    it('proposes changes for the requester to confirm and refuses a board without writes', async () => {
      const id = omsRequest()
      const proposed = await tool(token, 'propose_writes', {
        id,
        label: 'Swap SKU 869 for 552 on purchase 125',
        calls: [
          { method: 'PUT', path: '/api/admin/orders/purchases/125/items', body: { items: [] } },
          { method: 'DELETE', path: '/api/admin/orders/skus/869' },
        ],
      })
      expect(proposed.isError).toBe(false)
      expect(JSON.parse(proposed.text)).toMatchObject({ id, status: 'pending' })
      expect(shown[0]?.calls).toEqual([
        { method: 'PUT', path: '/api/admin/orders/purchases/125/items', body: { items: [] } },
        { method: 'DELETE', path: '/api/admin/orders/skus/869' },
      ])
      const techId = createRequest({ boardId: 'tech', title: 'x', requesterId: 'slack:U1' }).id
      const refused = await tool(token, 'propose_writes', {
        id: techId,
        label: 'x',
        calls: [{ method: 'POST', path: '/api/admin/orders/skus' }],
      })
      expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('writes are off') })
      const get = await tool(token, 'propose_writes', {
        id,
        label: 'x',
        calls: [{ method: 'GET', path: '/api/admin/orders/skus' }],
      })
      expect(get.isError).toBe(true)
    })

    it('refuses a reply with a link outside the board or a blocked phrase, and sends nothing', async () => {
      const id = omsRequest()
      const link = await tool(token, 'reply_to_request', { id, text: 'Veja em https://evil.example.com/x' })
      expect(link).toMatchObject({ isError: true, text: expect.stringContaining('nothing was sent') })
      const claim = await tool(token, 'comment_request', { id, text: 'Troquei o livro do kit.' })
      expect(claim).toMatchObject({ isError: true, text: expect.stringContaining('"troquei"') })
      const note = await tool(token, 'comment_request', {
        id,
        text: 'Troquei? Ver https://x.io',
        internal: true,
      })
      expect(note.isError).toBe(false)
      const fine = await tool(token, 'reply_to_request', {
        id,
        text: 'Veja https://app.example.com/compras/125',
      })
      expect(fine.isError).toBe(false)
      expect(listActivities(id).filter((activity) => activity.kind === 'message')).toHaveLength(1)
    })
  })
})
