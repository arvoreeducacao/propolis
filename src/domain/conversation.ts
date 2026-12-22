export interface ConversationEntry {
  id: number
  kind: string
  at: string
  actorId?: string
  voice?: string
  origin?: string
  data: Record<string, unknown>
}

export type ConversationItem<T extends ConversationEntry> =
  | { kind: 'day'; key: string; at: string }
  | { kind: 'message'; key: string; entry: T; continued: boolean }
  | { kind: 'notes'; key: string; entries: T[] }
  | { kind: 'work'; key: string; entry: T }
  | { kind: 'events'; key: string; entries: T[] }

const CONTINUED_MS = 5 * 60_000

function dayOf(iso: string): string {
  const date = new Date(iso)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function authorOf(entry: ConversationEntry): string {
  return [entry.actorId ?? entry.data.authorName ?? '', entry.voice === 'agent', entry.origin].join('|')
}

function continues(previous: ConversationEntry, entry: ConversationEntry): boolean {
  return (
    authorOf(previous) === authorOf(entry) &&
    new Date(entry.at).getTime() - new Date(previous.at).getTime() < CONTINUED_MS
  )
}

export function conversationItems<T extends ConversationEntry>(
  entries: T[],
  options: { showsEvent: (entry: T) => boolean; isAgent: (entry: T) => boolean; openingId?: number },
): ConversationItem<T>[] {
  const items: ConversationItem<T>[] = []
  let day: string | undefined
  for (const entry of entries) {
    const isMessage = entry.kind === 'message' || entry.id === options.openingId
    const isNote = entry.kind === 'internal_note'
    const isWork = entry.kind === 'agent_work'
    if (!isMessage && !isNote && !isWork && !options.showsEvent(entry)) continue
    if (dayOf(entry.at) !== day) {
      day = dayOf(entry.at)
      items.push({ kind: 'day', key: `day:${day}:${entry.id}`, at: entry.at })
    }
    const last = items.at(-1)
    if (isMessage) {
      const continued = last?.kind === 'message' && continues(last.entry, entry)
      items.push({ kind: 'message', key: `message:${entry.id}`, entry, continued })
    } else if (isWork) {
      items.push({ kind: 'work', key: `work:${entry.id}`, entry })
    } else if (isNote) {
      const joins =
        last?.kind === 'notes' &&
        options.isAgent(entry) &&
        last.entries.every((note) => options.isAgent(note))
      if (joins) last.entries.push(entry)
      else items.push({ kind: 'notes', key: `notes:${entry.id}`, entries: [entry] })
    } else if (last?.kind === 'events') {
      last.entries.push(entry)
    } else {
      items.push({ kind: 'events', key: `events:${entry.id}`, entries: [entry] })
    }
  }
  return items
}
