import { describe, expect, it } from 'vitest'
import { shouldDispatch } from './dispatcher.js'

describe('events that need action', () => {
  const request = {
    id: 'REQ-1',
    boardId: 'tech',
    number: 1,
    title: 'Login fails',
    summary: 'Login fails',
    description: '',
    stage: 'new',
    priority: 'medium',
    fields: {},
    requesterId: 'slack:U0000000001',
    stageSince: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as const

  it('sends only new requests and comments from people', () => {
    expect(shouldDispatch({ name: 'request.created', request: { ...request } })).toBe(true)
    expect(shouldDispatch({ name: 'request.status_changed', request: { ...request } })).toBe(false)
    expect(shouldDispatch({ name: 'request.assigned', request: { ...request } })).toBe(false)
    expect(shouldDispatch({ name: 'request.handed_off', request: { ...request } })).toBe(false)
    expect(shouldDispatch({ name: 'request.closed', request: { ...request } })).toBe(false)
  })

  it('sends the decision a person took on an approval', () => {
    expect(
      shouldDispatch({
        name: 'request.approval_decided',
        request: { ...request },
        activity: {
          id: 9,
          requestId: 'REQ-1',
          kind: 'approval_decided',
          at: '2026-01-01T00:00:00.000Z',
          actorId: 'slack:U0000000010',
          voice: 'team',
          origin: 'slack',
          data: { approvalId: 'approval-1', decision: 'approved' },
        },
      }),
    ).toBe(true)
  })

  it('sends a field that a person changed, never one the agent changed', () => {
    const change = (origin: 'board' | 'agent' | 'api') =>
      shouldDispatch({
        name: 'request.field_changed',
        request: { ...request },
        activity: {
          id: 10,
          requestId: 'REQ-1',
          kind: 'fields_changed',
          at: '2026-01-01T00:00:00.000Z',
          actorId: 'slack:U0000000010',
          origin,
          data: { changes: [{ key: 'queue', from: 'waiting', to: 'approved' }] },
        },
      })
    expect(change('board')).toBe(true)
    expect(change('agent')).toBe(false)
    expect(change('api')).toBe(false)
  })
})
