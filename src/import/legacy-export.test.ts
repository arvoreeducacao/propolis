import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { createRequest, getRequestOrThrow, listActivities, listRequests } from '../domain/requests.js'
import { importLegacyExport, mapStatus, numberFromId, parseLegacyExport } from './legacy-export.js'

const fixture = {
  schemaVersion: 1,
  requests: [
    {
      id: 'REQ-1',
      title: 'Export is empty',
      summary: 'Export returns no rows',
      description: 'The CSV export has only a header.',
      status: 'coletando_info',
      classification: { type: 'bug', product: 'web', area: 'reports', priority: 'high', platform: 'desktop' },
      requester: 'U0000000001',
      assignee: null,
      slack: { channel: 'C0000000001', threadTs: '1700000000.000100', threadKey: 'k1', source: 'canal' },
      createdAt: '2026-01-05T10:00:00.000Z',
      updatedAt: '2026-01-05T10:00:00.000Z',
      resolvedAt: null,
      reopenedAt: null,
      duplicateOf: null,
      conversation: [],
      internalComments: [],
      statusChanges: [],
      pullRequests: [],
      engineeringHandoff: null,
    },
    {
      id: 'REQ-7',
      title: 'Login loop on mobile',
      summary: '',
      description: 'Users bounce back to the login page.',
      status: 'aguardando_resposta',
      classification: { type: 'bug', product: 'mobile', area: null, priority: 'medium', platform: 'ios' },
      requester: 'U0000000002',
      assignee: 'U0000000009',
      slack: { channel: 'D0000000002', threadTs: '1700000100.000100', threadKey: 'k7', source: 'dm' },
      createdAt: '2026-01-06T10:00:00.000Z',
      updatedAt: '2026-01-08T10:00:00.000Z',
      resolvedAt: null,
      reopenedAt: null,
      duplicateOf: null,
      conversation: [
        {
          at: '2026-01-06T10:05:00.000Z',
          voice: 'agent',
          author: 'helper',
          text: 'Which OS version?',
          attachments: [],
        },
        {
          at: '2026-01-07T09:00:00.000Z',
          voice: 'person',
          author: 'U0000000002',
          text: 'Version 17',
          edited: true,
          attachments: [{ url: 'https://files.example.com/a.png', name: 'a.png', mimetype: 'image/png' }],
        },
        {
          at: '2026-01-08T10:00:00.000Z',
          voice: 'team',
          author: 'U0000000009',
          text: 'Can you retry?',
          notForAgent: true,
        },
      ],
      internalComments: [
        { at: '2026-01-06T12:00:00.000Z', author: 'U0000000009', text: 'Looks like a cookie issue' },
      ],
      statusChanges: [
        { at: '2026-01-06T10:01:00.000Z', from: 'coletando_info', to: 'investigando', author: 'helper' },
        {
          at: '2026-01-08T10:00:00.000Z',
          from: 'investigando',
          to: 'aguardando_resposta',
          author: 'U0000000009',
        },
      ],
      pullRequests: [
        {
          url: 'https://git.example.com/acme/app/pull/12',
          repository: 'acme/app',
          number: 12,
          linkedAt: '2026-01-07T12:00:00.000Z',
          linkedBy: 'U0000000009',
        },
      ],
      engineeringHandoff: {
        at: '2026-01-06T11:00:00.000Z',
        title: 'Cookie loop',
        ask: 'Check the session cookie',
        investigation: 'Reproduced on one device',
        diagnosis: 'SameSite attribute missing',
        prompt: 'Fix the cookie attributes',
        stage: 'investigando',
      },
    },
    {
      id: 'REQ-12',
      title: 'Same export bug',
      summary: 'Duplicate',
      description: '',
      status: 'cancelado',
      classification: { type: 'bug', product: 'web', priority: 'low' },
      requester: 'U0000000003',
      assignee: 'U0000000009',
      slack: { channel: 'C0000000001', threadTs: '1700000200.000100', threadKey: 'k12', source: 'canal' },
      createdAt: '2026-01-07T10:00:00.000Z',
      updatedAt: '2026-01-09T10:00:00.000Z',
      resolvedAt: '2026-01-09T10:00:00.000Z',
      reopenedAt: null,
      duplicateOf: 'REQ-1',
      conversation: [],
      internalComments: [],
      statusChanges: [
        { at: '2026-01-09T10:00:00.000Z', from: 'coletando_info', to: 'cancelado', author: 'U0000000009' },
      ],
      pullRequests: [],
      engineeringHandoff: null,
    },
    {
      id: 'REQ-20',
      title: 'Add dark mode',
      summary: '',
      description: '',
      status: 'resolvido',
      classification: { type: 'request', product: 'web' },
      requester: 'U0000000004',
      assignee: 'U0000000009',
      slack: null,
      createdAt: '2026-01-02T10:00:00.000Z',
      updatedAt: '2026-01-10T10:00:00.000Z',
      resolvedAt: '2026-01-10T09:00:00.000Z',
      reopenedAt: null,
      duplicateOf: null,
      conversation: [
        { at: '2026-01-10T09:00:00.000Z', voice: 'team', author: 'U0000000009', text: 'Shipped' },
      ],
      internalComments: [],
      statusChanges: [
        { at: '2026-01-10T09:00:00.000Z', from: 'em_progresso', to: 'resolvido', author: 'U0000000009' },
      ],
      pullRequests: [],
      engineeringHandoff: null,
    },
  ],
  rotation: { members: [] },
  queue: {},
}

describe('legacy export import', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
  })

  it('maps statuses to stages', () => {
    expect(mapStatus('escalado')).toEqual({ stage: 'investigating' })
    expect(mapStatus('on_hold')).toEqual({ stage: 'doing' })
    expect(mapStatus('aguardando_confirmacao')).toEqual({ stage: 'waiting_requester' })
    expect(mapStatus('resolvido')).toEqual({ stage: 'done', resolution: 'resolved' })
    expect(mapStatus('cancelado')).toEqual({ stage: 'done', resolution: 'canceled' })
    expect(mapStatus('cancelado', 'REQ-1')).toEqual({ stage: 'done', resolution: 'duplicate' })
    expect(() => mapStatus('mystery')).toThrow()
  })

  it('parses numbers from ids', () => {
    expect(numberFromId('REQ-123', 'REQ-')).toBe(123)
    expect(() => numberFromId('OTHER-1', 'REQ-')).toThrow()
  })

  it('imports requests with activities and keeps ids and numbers', () => {
    const report = importLegacyExport(parseLegacyExport(fixture), { boardId: 'tech', prefix: 'REQ-' })
    expect(report).toMatchObject({ total: 4, open: 2, closed: 2, imported: 4, skipped: 0, verified: true })
    expect(report.failed).toEqual([])

    const request = getRequestOrThrow('REQ-7')
    expect(request.number).toBe(7)
    expect(request.stage).toBe('waiting_requester')
    expect(request.fields).toEqual({ product: 'mobile', platform: 'ios' })
    expect(request.type).toBe('bug')
    expect(request.requesterId).toBe('slack:U0000000002')
    expect(request.ownerId).toBe('slack:U0000000009')
    expect(request.slack?.source).toBe('dm')
    expect(request.lastVoice).toBe('team')
    expect(request.stageSince).toBe('2026-01-08T10:00:00.000Z')

    const activities = listActivities('REQ-7')
    expect(activities.map((activity) => activity.kind)).toEqual([
      'created',
      'stage_changed',
      'message',
      'handoff',
      'internal_note',
      'message',
      'pull_request',
      'message',
      'stage_changed',
    ])
    expect(
      activities.every((activity) => activity.origin === 'import' && activity.slackTs === undefined),
    ).toBe(true)
    const reply = activities.find((activity) => activity.voice === 'requester' && activity.kind === 'message')
    expect(reply?.data.text).toBe('Version 17')

    expect(getRequestOrThrow('REQ-12').resolution).toBe('duplicate')
    expect(getRequestOrThrow('REQ-12').closedAt).toBe('2026-01-09T10:00:00.000Z')
    expect(getRequestOrThrow('REQ-20').resolution).toBe('resolved')
    expect(getRequestOrThrow('REQ-1').priority).toBe('high')
    expect(getRequestOrThrow('REQ-12').slack).toEqual({
      channel: 'C0000000001',
      threadTs: '1700000200.000100',
      source: 'channel',
    })
    expect(createRequest({ boardId: 'tech', title: 'Next', requesterId: 'slack:U1' }).id).toBe('REQ-21')
  })

  it('is idempotent', () => {
    const data = parseLegacyExport(fixture)
    importLegacyExport(data, { boardId: 'tech', prefix: 'REQ-' })
    const again = importLegacyExport(data, { boardId: 'tech', prefix: 'REQ-' })
    expect(again).toMatchObject({ total: 4, imported: 0, skipped: 4, verified: true })
    expect(listRequests({ boardId: 'tech' })).toHaveLength(4)
  })

  it('reports failures and refuses a wrong prefix', () => {
    const broken = parseLegacyExport({
      ...fixture,
      requests: [{ ...fixture.requests[0], id: 'REQ-30', status: 'mystery' }, fixture.requests[3]],
    })
    const report = importLegacyExport(broken, { boardId: 'tech', prefix: 'REQ-' })
    expect(report.imported).toBe(1)
    expect(report.failed[0]?.id).toBe('REQ-30')
    expect(report.verified).toBe(false)
    expect(() => importLegacyExport(broken, { boardId: 'tech', prefix: 'X-' })).toThrow()
  })

  it('rejects an unsupported schema version', () => {
    expect(() => parseLegacyExport({ ...fixture, schemaVersion: 2 })).toThrow()
  })
})
