import { describe, expect, it } from 'vitest'
import { type ConversationEntry, conversationItems } from './conversation.js'

let nextId = 1
const entry = (kind: string, at: string, extra: Partial<ConversationEntry> = {}): ConversationEntry => ({
  id: nextId++,
  kind,
  at: `2026-12-${at}:00`,
  data: {},
  ...extra,
})
const options = {
  showsEvent: (item: ConversationEntry) => item.kind !== 'handoff',
  isAgent: (item: ConversationEntry) => item.voice === 'agent',
}

describe('conversationItems', () => {
  it('continues a message only for the same author within minutes', () => {
    const items = conversationItems(
      [
        entry('message', '21T10:00', { actorId: 'a' }),
        entry('message', '21T10:02', { actorId: 'a' }),
        entry('message', '21T10:03', { actorId: 'b' }),
        entry('message', '21T10:30', { actorId: 'b' }),
      ],
      options,
    )
    expect(items.filter((item) => item.kind === 'message').map((item) => item.continued)).toEqual([
      false,
      true,
      false,
      false,
    ])
  })

  it('starts each day once and skips events with nothing to show', () => {
    const items = conversationItems(
      [
        entry('handoff', '20T10:00'),
        entry('stage_changed', '21T10:00'),
        entry('owner_changed', '21T10:01'),
        entry('message', '22T09:00', { actorId: 'a' }),
      ],
      options,
    )
    expect(items.map((item) => item.kind)).toEqual(['day', 'events', 'day', 'message'])
    expect(items[1]).toMatchObject({ entries: [{ kind: 'stage_changed' }, { kind: 'owner_changed' }] })
  })

  it('gathers the notes of the agent and keeps the notes of people apart', () => {
    const items = conversationItems(
      [
        entry('internal_note', '21T10:00', { voice: 'agent' }),
        entry('internal_note', '21T10:01', { voice: 'agent' }),
        entry('internal_note', '21T10:02', { actorId: 'a' }),
      ],
      options,
    )
    expect(items.flatMap((item) => (item.kind === 'notes' ? [item.entries.length] : []))).toEqual([2, 1])
  })

  it('shows the opening as a message', () => {
    const opening = entry('created', '21T10:00', { origin: 'slack' })
    const items = conversationItems([opening], { ...options, openingId: opening.id })
    expect(items.map((item) => item.kind)).toEqual(['day', 'message'])
  })
})
