export type ShortcodesByHexcode = Record<string, string | string[]>

const FIRST_SKIN_TONE = 0x1f3fb
const EMOJI_STYLE = '\u{FE0F}'

export function emojiNames(shortcodes: ShortcodesByHexcode): Map<string, string> {
  const names = new Map<string, string>()
  for (const [hexcode, codes] of Object.entries(shortcodes)) {
    const points = hexcode.split('-').map((point) => Number.parseInt(point, 16))
    const glyph = String.fromCodePoint(...points) + (points.length === 1 ? EMOJI_STYLE : '')
    for (const code of [codes].flat()) names.set(code, glyph)
  }
  return names
}

export function emojiGlyph(names: ReadonlyMap<string, string>, name: string): string | undefined {
  const [base = '', tone] = name.split('::skin-tone-')
  const glyph = names.get(base)
  if (!glyph || !tone) return glyph
  const [first = '', ...rest] = [...glyph.replace(EMOJI_STYLE, '')]
  return first + String.fromCodePoint(FIRST_SKIN_TONE + Number(tone) - 2) + rest.join('')
}
