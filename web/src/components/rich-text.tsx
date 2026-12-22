import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type Dialect, type Inline, parseMarkdown } from '../../../src/domain/markdown.js'
import { type TextToken, textTokenizer } from '../../../src/domain/tokens.js'
import { useAppData } from '../data.js'
import { useEmoji } from '../emoji.js'
import { useI18n } from '../i18n.js'
import { Icon } from './icons.js'

const TokensContext = createContext<(text: string) => TextToken[]>((text) => [{ kind: 'text', text }])

export function RichTextProvider({ children }: { children: ReactNode }) {
  const { people } = useAppData()
  const emoji = useEmoji()
  const tokenize = useMemo(() => textTokenizer(people), [people])
  return <TokensContext.Provider value={(text) => tokenize(text, emoji)}>{children}</TokensContext.Provider>
}

function keyed<T>(items: T[]): { key: string; value: T }[] {
  return items.map((value, position) => ({ key: `${position}:${JSON.stringify(value).slice(0, 40)}`, value }))
}

function Tokens({ value }: { value: string }) {
  const tokens = useContext(TokensContext)(value)
  return (
    <>
      {keyed(tokens).map(({ key, value: token }) => {
        if (token.kind === 'text') return <Fragment key={key}>{token.text}</Fragment>
        return (
          <span
            className={token.kind}
            key={key}
            title={token.kind === 'emoji' ? `:${token.name}:` : undefined}
          >
            {token.text}
          </span>
        )
      })}
    </>
  )
}

function InlineNodes({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        const key = `${index}:${node.kind}`
        if (node.kind === 'text') return <Tokens key={key} value={node.text} />
        if (node.kind === 'code') return <code key={key}>{node.text}</code>
        if (node.kind === 'link')
          return (
            <a key={key} href={node.href} target="_blank" rel="noreferrer" title={node.href}>
              {keyed(node.children).map(({ key: childKey, value: child }) =>
                child.kind === 'text' ? (
                  <Fragment key={childKey}>{child.text}</Fragment>
                ) : (
                  <InlineNodes key={childKey} nodes={[child]} />
                ),
              )}
            </a>
          )
        const Tag = node.kind === 'strong' ? 'strong' : node.kind === 'em' ? 'em' : 's'
        return (
          <Tag key={key}>
            <InlineNodes nodes={node.children} />
          </Tag>
        )
      })}
    </>
  )
}

interface ListEntry {
  item: Inline[]
  nested: ListEntry[]
}

function listTree(items: Inline[][], depths: number[]): ListEntry[] {
  const roots: ListEntry[] = []
  const open: ListEntry[] = []
  items.forEach((item, index) => {
    const entry: ListEntry = { item, nested: [] }
    const depth = Math.min(depths[index] ?? 0, open.length)
    open.length = depth
    ;(open.at(-1)?.nested ?? roots).push(entry)
    open.push(entry)
  })
  return roots
}

function ListBlock({ entries, ordered }: { entries: ListEntry[]; ordered: boolean }) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <List>
      {keyed(entries).map(({ key, value }) => (
        <li key={key}>
          <InlineNodes nodes={value.item} />
          {value.nested.length > 0 ? <ListBlock entries={value.nested} ordered={ordered} /> : null}
        </li>
      ))}
    </List>
  )
}

export function RichText({ value, dialect = 'slack' }: { value: string; dialect?: Dialect }) {
  const blocks = useMemo(() => parseMarkdown(value, dialect), [value, dialect])
  return (
    <div className="md">
      {blocks.map((block, index) => {
        const key = `${index}:${block.kind}`
        if (block.kind === 'code')
          return (
            <pre key={key}>
              <code>{block.text}</code>
            </pre>
          )
        if (block.kind === 'list')
          return <ListBlock key={key} entries={listTree(block.items, block.depths)} ordered={block.ordered} />
        if (block.kind === 'table')
          return (
            <div className="md-table" key={key}>
              <table>
                <thead>
                  <tr>
                    {keyed(block.header).map((cell) => (
                      <th key={cell.key}>
                        <InlineNodes nodes={cell.value} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keyed(block.rows).map((row) => (
                    <tr key={row.key}>
                      {keyed(row.value).map((cell) => (
                        <td key={cell.key}>
                          <InlineNodes nodes={cell.value} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        const Tag = block.kind === 'heading' ? 'h4' : block.kind === 'quote' ? 'blockquote' : 'p'
        return (
          <Tag key={key}>
            <InlineNodes nodes={block.children} />
          </Tag>
        )
      })}
    </div>
  )
}

const CLAMP_HEIGHT = 176
const CLAMP_SLACK = 64

export function Clamp({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const content = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const element = content.current
    if (!element) return
    const measure = () => setLong(element.offsetHeight > CLAMP_HEIGHT + CLAMP_SLACK)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const reveal = () => setOpen(true)
    element.addEventListener('focusin', reveal)
    return () => {
      observer.disconnect()
      element.removeEventListener('focusin', reveal)
    }
  }, [])
  const cut = long && !open
  return (
    <>
      <div className={`clamp ${cut ? 'cut' : ''}`} style={cut ? { maxHeight: CLAMP_HEIGHT } : undefined}>
        <div ref={content}>{children}</div>
      </div>
      {long ? (
        <button type="button" className="more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('text.less') : t('text.more')}
          <Icon name={open ? 'caret-up' : 'caret-down'} size={12} />
        </button>
      ) : null}
    </>
  )
}
