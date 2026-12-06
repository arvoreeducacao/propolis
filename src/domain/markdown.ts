export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  | { kind: 'strike'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

export type Block =
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'heading'; children: Inline[] }
  | { kind: 'quote'; children: Inline[] }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][] }

const FENCE = /^\s*```/
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const SAFE_LINK = /^(https?:\/\/|mailto:)/i

function cells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableStart(lines: string[], index: number): boolean {
  const current = lines[index] ?? ''
  const next = lines[index + 1] ?? ''
  return current.includes('|') && TABLE_RULE.test(next)
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? ''
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    QUOTE.test(line) ||
    BULLET.test(line) ||
    NUMBERED.test(line) ||
    isTableStart(lines, index)
  )
}

const INLINE_RULES: { pattern: RegExp; build: (match: RegExpExecArray) => Inline | undefined }[] = [
  { pattern: /`([^`]+)`/, build: (match) => ({ kind: 'code', text: match[1] ?? '' }) },
  {
    pattern: /\[([^\]]+)\]\(([^)\s]+)\)/,
    build: (match) => {
      const href = match[2] ?? ''
      return SAFE_LINK.test(href) ? { kind: 'link', href, children: parseInline(match[1] ?? '') } : undefined
    },
  },
  { pattern: /\*\*([^*]+?)\*\*|__([^_]+?)__/, build: (match) => strong(match[1] ?? match[2] ?? '') },
  { pattern: /~~([^~]+?)~~/, build: (match) => ({ kind: 'strike', children: parseInline(match[1] ?? '') }) },
  {
    pattern: /(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?!\w)/,
    build: (match) => ({ kind: 'em', children: parseInline(match[1] ?? match[2] ?? '') }),
  },
]

function strong(text: string): Inline {
  return { kind: 'strong', children: parseInline(text) }
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let rest = text
  while (rest.length > 0) {
    let best: { index: number; length: number; node: Inline } | undefined
    for (const rule of INLINE_RULES) {
      const match = rule.pattern.exec(rest)
      if (!match || (best && match.index >= best.index)) continue
      const node = rule.build(match)
      if (node) best = { index: match.index, length: match[0].length, node }
    }
    if (!best) {
      out.push({ kind: 'text', text: rest })
      break
    }
    if (best.index > 0) out.push({ kind: 'text', text: rest.slice(0, best.index) })
    out.push(best.node)
    rest = rest.slice(best.index + best.length)
  }
  return out
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }
    if (FENCE.test(line)) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !FENCE.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      blocks.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', children: parseInline(heading[1] ?? '') })
      index += 1
      continue
    }
    if (isTableStart(lines, index)) {
      const header = cells(line).map(parseInline)
      const rows: Inline[][][] = []
      index += 2
      while (
        index < lines.length &&
        (lines[index] ?? '').includes('|') &&
        (lines[index] ?? '').trim() !== ''
      ) {
        rows.push(cells(lines[index] ?? '').map(parseInline))
        index += 1
      }
      blocks.push({ kind: 'table', header, rows })
      continue
    }
    if (QUOTE.test(line)) {
      const body: string[] = []
      while (index < lines.length && QUOTE.test(lines[index] ?? '')) {
        body.push(QUOTE.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ kind: 'quote', children: parseInline(body.join('\n')) })
      continue
    }
    const ordered = NUMBERED.test(line)
    if (ordered || BULLET.test(line)) {
      const pattern = ordered ? NUMBERED : BULLET
      const items: Inline[][] = []
      while (index < lines.length && pattern.test(lines[index] ?? '')) {
        items.push(parseInline(pattern.exec(lines[index] ?? '')?.[1] ?? ''))
        index += 1
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    const body: string[] = []
    while (index < lines.length && (lines[index] ?? '').trim() !== '' && !startsBlock(lines, index)) {
      body.push(lines[index] ?? '')
      index += 1
    }
    if (body.length === 0) {
      body.push(line)
      index += 1
    }
    blocks.push({ kind: 'paragraph', children: parseInline(body.join('\n')) })
  }
  return blocks
}
