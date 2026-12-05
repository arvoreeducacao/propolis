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
})
