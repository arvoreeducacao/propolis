import { describe, expect, it } from 'vitest'
import { blockedPhraseIn, linksOutside, replyRuleIssue } from './reply-rules.js'

const OMS = 'https://app.example.com'

describe('reply rules', () => {
  it('finds links outside the allowed origins, with or without a scheme', () => {
    expect(linksOutside(`Veja ${OMS}/compras/125 e [a nota](${OMS}/notas/9)`, [OMS])).toEqual([])
    expect(linksOutside('Abra https://app.example.com.evil.io/x e www.google.com', [OMS])).toEqual([
      'https://app.example.com.evil.io/x',
      'www.google.com',
    ])
    expect(linksOutside('Abra http://app.example.com/compras', [OMS])).toEqual([
      'http://app.example.com/compras',
    ])
  })

  it('finds a blocked phrase as a whole word, without accents and across spaces', () => {
    const phrases = ['troquei', 'excluí', 'pronto:', 'a gente vai', 'vou']
    expect(blockedPhraseIn('Troquei o livro do kit', phrases)).toBe('troquei')
    expect(blockedPhraseIn('Exclui a linha da OC', phrases)).toBe('excluí')
    expect(blockedPhraseIn('Pronto: está feito', phrases)).toBe('pronto:')
    expect(blockedPhraseIn('A  gente vai olhar', phrases)).toBe('a gente vai')
    expect(blockedPhraseIn('O destroquei não existe e o vouchers também não', phrases)).toBeUndefined()
  })

  it('explains what to fix and passes text with no rules', () => {
    expect(replyRuleIssue(undefined, 'https://evil.io')).toBeUndefined()
    expect(replyRuleIssue({ linkOrigins: [OMS] }, 'https://evil.io')).toMatch(/links outside .*evil\.io/)
    expect(replyRuleIssue({ blockedPhrases: ['alterei'] }, 'Alterei a OC')).toMatch(
      /"alterei" is a blocked phrase/,
    )
  })
})
