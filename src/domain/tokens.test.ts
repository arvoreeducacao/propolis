import { describe, expect, it } from 'vitest'
import { emojiGlyph, emojiNames } from './emoji.js'
import { textTokenizer } from './tokens.js'

const tokenize = textTokenizer([
  { name: 'Ana', slackUserId: 'U1' },
  { name: 'Ana Beatriz Rocha', slackUserId: 'U2' },
])
const names = emojiNames({ '1F44D': ['+1', 'thumbsup'], '2764': 'heart' })
const emoji = (name: string) => emojiGlyph(names, name)

describe('textTokenizer', () => {
  it('marks the full known name, the Slack mention and an unknown first name', () => {
    const mentions = tokenize('Hi @Ana Beatriz Rocha, <@U1> and @Caio').filter(
      (token) => token.kind === 'mention',
    )
    expect(mentions.map((token) => token.text)).toEqual(['@Ana Beatriz Rocha', '@Ana', '@Caio'])
  })

  it('leaves e-mail addresses and clock times alone', () => {
    expect(tokenize('write to ana@example.com at 10:30:45', emoji)).toEqual([
      { kind: 'text', text: 'write to ana@example.com at 10:30:45' },
    ])
  })

  it('draws the emoji it knows and keeps the others by name', () => {
    expect(tokenize('ok :+1: :honeycomb_team:', emoji)).toEqual([
      { kind: 'text', text: 'ok ' },
      { kind: 'emoji', text: '\u{1F44D}\u{FE0F}', name: '+1' },
      { kind: 'text', text: ' :honeycomb_team:' },
    ])
    expect(emoji('+1::skin-tone-3')).toBe('\u{1F44D}\u{1F3FC}')
  })
})
