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
  | { kind: 'list'; ordered: boolean; items: Inline[][]; depths: number[] }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][] }

const FENCE = /^\s*```/
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const BULLET = /^(\s*)[-*+•◦▪]\s+(.*)$/
const NUMBERED = /^(\s*)\d{1,3}[.)]\s+(.*)$/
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

export type Dialect = 'markdown' | 'slack'

interface InlineRule {
  pattern: RegExp
  build: (match: RegExpExecArray, dialect: Dialect) => Inline | undefined
}

const MAX_SHOWN_URL = 48

export function shortUrl(url: string): string {
  const bare = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')
  return bare.length > MAX_SHOWN_URL ? `${bare.slice(0, MAX_SHOWN_URL - 1)}…` : bare
}

function repeatsUrl(label: string, url: string): boolean {
  const bare = (value: string) => value.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  return label.endsWith('…') ? bare(url).startsWith(bare(label.slice(0, -1))) : bare(label) === bare(url)
}

function linkTo(href: string, label: string | undefined, dialect: Dialect): Inline | undefined {
  if (!SAFE_LINK.test(href)) return undefined
  const shown = label?.trim()
  const children: Inline[] =
    !shown || repeatsUrl(shown, href)
      ? [{ kind: 'text', text: shortUrl(href) }]
      : shown.includes('://')
        ? [{ kind: 'text', text: shown }]
        : parseInline(shown, dialect)
  return { kind: 'link', href, children }
}

const CODE_RULE: InlineRule = {
  pattern: /`([^`]+)`/,
  build: (match) => ({ kind: 'code', text: match[1] ?? '' }),
}

const LINK_RULES: InlineRule[] = [
  {
    pattern: /\[([^\]]+)\]\(([^)\s]+)\)/,
    build: (match, dialect) => linkTo(match[2] ?? '', match[1], dialect),
  },
  {
    pattern: /<((?:https?:\/\/|mailto:)[^\s<>|]+)(?:\|([^<>]*))?>/,
    build: (match, dialect) => linkTo(match[1] ?? '', match[2], dialect),
  },
  {
    pattern: /([^\s()]+) \((https?:\/\/[^\s()]+)\)/,
    build: (match, dialect) =>
      repeatsUrl(match[1] ?? '', match[2] ?? '') ? linkTo(match[2] ?? '', undefined, dialect) : undefined,
  },
  {
    pattern: /https?:\/\/[^\s<>()[\]"']*[^\s<>()[\]"'.,;:!?*_~`]/,
    build: (match, dialect) => linkTo(match[0], undefined, dialect),
  },
]

const strong = (text: string, dialect: Dialect): Inline => ({
  kind: 'strong',
  children: parseInline(text, dialect),
})

const EMPHASIS: Record<Dialect, InlineRule[]> = {
  markdown: [
    {
      pattern: /\*\*([^*]+?)\*\*|__([^_]+?)__/,
      build: (match, dialect) => strong(match[1] ?? match[2] ?? '', dialect),
    },
    {
      pattern: /~~([^~]+?)~~/,
      build: (match, dialect) => ({ kind: 'strike', children: parseInline(match[1] ?? '', dialect) }),
    },
    {
      pattern: /(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?!\w)/,
      build: (match, dialect) => ({
        kind: 'em',
        children: parseInline(match[1] ?? match[2] ?? '', dialect),
      }),
    },
  ],
  slack: [
    {
      pattern: /\*\*([^*\n]+?)\*\*|(?<![\p{L}\p{N}*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\p{L}\p{N}])/u,
      build: (match, dialect) => strong(match[1] ?? match[2] ?? '', dialect),
    },
    {
      pattern: /(?<![\p{L}\p{N}~])~([^~\s](?:[^~\n]*[^~\s])?)~(?![\p{L}\p{N}])/u,
      build: (match, dialect) => ({ kind: 'strike', children: parseInline(match[1] ?? '', dialect) }),
    },
    {
      pattern: /(?<![\p{L}\p{N}_])_([^_\s](?:[^_\n]*[^_\s])?)_(?![\p{L}\p{N}])/u,
      build: (match, dialect) => ({ kind: 'em', children: parseInline(match[1] ?? '', dialect) }),
    },
  ],
}

export function parseInline(text: string, dialect: Dialect = 'markdown'): Inline[] {
  const rules = [CODE_RULE, ...LINK_RULES, ...EMPHASIS[dialect]]
  const out: Inline[] = []
  let rest = text
  while (rest.length > 0) {
    let best: { index: number; length: number; node: Inline } | undefined
    for (const rule of rules) {
      const match = rule.pattern.exec(rest)
      if (!match || (best && match.index >= best.index)) continue
      const node = rule.build(match, dialect)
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

function listDepths(indents: number[]): number[] {
  const levels: number[] = []
  return indents.map((indent) => {
    while (levels.length > 1 && indent < (levels.at(-1) as number)) levels.pop()
    if (levels.length === 0 || indent > (levels.at(-1) as number)) levels.push(indent)
    return levels.length - 1
  })
}

export function parseMarkdown(source: string, dialect: Dialect = 'markdown'): Block[] {
  const inline = (text: string) => parseInline(text, dialect)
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
      blocks.push({ kind: 'heading', children: inline(heading[1] ?? '') })
      index += 1
      continue
    }
    if (isTableStart(lines, index)) {
      const header = cells(line).map(inline)
      const rows: Inline[][][] = []
      index += 2
      while (
        index < lines.length &&
        (lines[index] ?? '').includes('|') &&
        (lines[index] ?? '').trim() !== ''
      ) {
        rows.push(cells(lines[index] ?? '').map(inline))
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
      blocks.push({ kind: 'quote', children: inline(body.join('\n')) })
      continue
    }
    const ordered = NUMBERED.test(line)
    if (ordered || BULLET.test(line)) {
      const pattern = ordered ? NUMBERED : BULLET
      const items: Inline[][] = []
      const indents: number[] = []
      while (index < lines.length && pattern.test(lines[index] ?? '')) {
        const item = pattern.exec(lines[index] ?? '')
        indents.push(item?.[1]?.length ?? 0)
        items.push(inline(item?.[2] ?? ''))
        index += 1
      }
      blocks.push({ kind: 'list', ordered, items, depths: listDepths(indents) })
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
    blocks.push({ kind: 'paragraph', children: inline(body.join('\n')) })
  }
  return blocks
}
