import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { createBoard } from './boards.js'
import { clearRequestEventListeners, onRequestEvent } from './events.js'
import {
  addMessage,
  assignOwner,
  changeStage,
  createRequest,
  findRequestBySlackThread,
  listActivities,
  listRequests,
  moveToBoard,
} from './requests.js'
import type { RequestEventName } from './types.js'

describe('requests', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
    clearRequestEventListeners()
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
    createBoard({ id: 'it', name: 'IT', prefix: 'IT-' })
  })

  it('numbers requests per board and emits events', async () => {
    const events: RequestEventName[] = []
    onRequestEvent((event) => {
      events.push(event.name)
    })
    const first = createRequest({ boardId: 'tech', title: 'Login fails', requesterId: 'slack:U1' })
    const second = createRequest({
      boardId: 'tech',
      title: 'Report is empty',
      requesterId: 'slack:U2',
      slack: { channel: 'C1', threadTs: '1.1', source: 'channel' },
    })
    expect(first.id).toBe('REQ-1')
    expect(second.id).toBe('REQ-2')
    expect(findRequestBySlackThread('C1', '1.1')?.id).toBe('REQ-2')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['request.created', 'request.created'])
  })

  it('records messages once per slack ts and tracks the last voice', () => {
    const request = createRequest({ boardId: 'tech', title: 'Login fails', requesterId: 'slack:U1' })
    addMessage({ requestId: request.id, text: 'Looking', voice: 'team', origin: 'board', slackTs: '2.2' })
    const duplicate = addMessage({
      requestId: request.id,
      text: 'Looking',
      voice: 'team',
      origin: 'slack',
      slackTs: '2.2',
    })
    expect(duplicate).toBeUndefined()
    expect(listActivities(request.id).filter((activity) => activity.kind === 'message')).toHaveLength(1)
    expect(listRequests({ boardId: 'tech' })[0]?.lastVoice).toBe('team')
  })

  it('closes, assigns and moves between boards', () => {
    const request = createRequest({ boardId: 'tech', title: 'Laptop broken', requesterId: 'slack:U1' })
    assignOwner({ requestId: request.id, ownerId: 'slack:U9' })
    const moved = moveToBoard({ requestId: request.id, boardId: 'it', reason: 'hardware' })
    expect(moved.id).toBe('IT-1')
    expect(moved.movedFrom).toBe('REQ-1')
    const done = changeStage({ requestId: moved.id, stage: 'done' })
    expect(done.resolution).toBe('resolved')
    expect(listRequests({ open: true })).toHaveLength(0)
  })
})
