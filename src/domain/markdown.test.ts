import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown } from './markdown.js'

describe('markdown', () => {
  it('reads bold, italics, code, strikethrough and safe links', () => {
    expect(parseInline('a **b** _c_ `d` ~~e~~ [f](https://example.com)')).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'strong', children: [{ kind: 'text', text: 'b' }] },
      { kind: 'text', text: ' ' },
      { kind: 'em', children: [{ kind: 'text', text: 'c' }] },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'd' },
      { kind: 'text', text: ' ' },
      { kind: 'strike', children: [{ kind: 'text', text: 'e' }] },
      { kind: 'text', text: ' ' },
      { kind: 'link', href: 'https://example.com', children: [{ kind: 'text', text: 'f' }] },
    ])
  })

  it('keeps unsafe links and snake_case words as text', () => {
    expect(parseInline('[x](javascript:alert(1)) user_id_value')).toEqual([
      { kind: 'text', text: '[x](javascript:alert(1)) user_id_value' },
    ])
  })

  it('reads headings, lists, quotes, code blocks, tables and paragraphs', () => {
    const blocks = parseMarkdown(
      [
        '# Title',
        'First line',
        'second line',
        '',
        '- one',
        '- two',
        '1. first',
        '> quoted',
        '```',
        'select 1',
        '```',
        '| School | Books |',
        '| --- | ---: |',
        '| North | 120 |',
      ].join('\n'),
    )
    expect(blocks.map((block) => block.kind)).toEqual([
      'heading',
      'paragraph',
      'list',
      'list',
      'quote',
      'code',
      'table',
    ])
    expect(blocks[1]).toEqual({
      kind: 'paragraph',
      children: [{ kind: 'text', text: 'First line\nsecond line' }],
    })
    expect(blocks[2]).toMatchObject({ ordered: false, items: [[{ text: 'one' }], [{ text: 'two' }]] })
    expect(blocks[3]).toMatchObject({ ordered: true })
    expect(blocks[5]).toEqual({ kind: 'code', text: 'select 1' })
    expect(blocks[6]).toEqual({
      kind: 'table',
      header: [[{ kind: 'text', text: 'School' }], [{ kind: 'text', text: 'Books' }]],
      rows: [[[{ kind: 'text', text: 'North' }], [{ kind: 'text', text: '120' }]]],
    })
  })
})
