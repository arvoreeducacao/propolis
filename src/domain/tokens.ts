export type TextToken =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; text: string }
  | { kind: 'emoji'; text: string; name: string }

export interface NamedPerson {
  name: string
  slackUserId?: string
}

export type EmojiLookup = (name: string) => string | undefined

const SLACK_MENTION = '<@(?<id>[A-Z0-9]+)(?:\\|[^>]*)?>'
const EMOJI = ":(?<emoji>[a-z0-9_+'-]+(?:::skin-tone-[2-6])?):"

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function textTokenizer(people: NamedPerson[]): (text: string, emoji?: EmojiLookup) => TextToken[] {
  const names = [...new Set(people.map((person) => person.name.normalize('NFC').trim()))]
    .filter((name) => name.length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
  const mention = `(?<![\\p{L}\\p{N}._])@(?<name>${[...names, "\\p{L}[\\p{L}\\p{N}_'-]*"].join('|')})(?![\\p{L}\\p{N}_])`
  const pattern = new RegExp(`${SLACK_MENTION}|${mention}|${EMOJI}`, 'giu')
  const bySlackId = new Map(people.map((person) => [person.slackUserId, person.name]))
  return (text, emoji) => {
    const source = text.normalize('NFC')
    const tokens: TextToken[] = []
    let last = 0
    for (const match of source.matchAll(pattern)) {
      const { id, name, emoji: shortcode } = match.groups ?? {}
      const token: TextToken | undefined = id
        ? { kind: 'mention', text: `@${bySlackId.get(id) ?? id}` }
        : name
          ? { kind: 'mention', text: match[0] }
          : undefined
      const glyph = shortcode ? emoji?.(shortcode) : undefined
      const found =
        token ?? (glyph && shortcode ? { kind: 'emoji' as const, text: glyph, name: shortcode } : undefined)
      if (!found) continue
      if (match.index > last) tokens.push({ kind: 'text', text: source.slice(last, match.index) })
      tokens.push(found)
      last = match.index + match[0].length
    }
    if (last < source.length) tokens.push({ kind: 'text', text: source.slice(last) })
    return tokens
  }
}
