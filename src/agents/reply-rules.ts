import type { AgentReplyRules } from '../domain/types.js'

const ANY_LINK = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>|()[\]]+/gi

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function originOf(link: string): string | undefined {
  try {
    return new URL(link).origin
  } catch {
    return undefined
  }
}

export function linksOutside(text: string, origins: readonly string[]): string[] {
  const allowed = new Set(origins.map((origin) => originOf(origin)).filter(Boolean))
  const links = text.match(ANY_LINK) ?? []
  return [...new Set(links.filter((link) => !allowed.has(originOf(link))))]
}

export function blockedPhraseIn(text: string, phrases: readonly string[]): string | undefined {
  const folded = fold(text)
  return phrases.find((phrase) => {
    const target = fold(phrase.trim())
    if (!target) return false
    const words = target.split(/\s+/).map(escapeRegExp).join('\\s+')
    return new RegExp(`(?<![\\p{L}\\p{N}_])${words}(?![\\p{L}\\p{N}_])`, 'u').test(folded)
  })
}

export function replyRuleIssue(rules: AgentReplyRules | undefined, text: string): string | undefined {
  if (!rules) return undefined
  if (rules.linkOrigins?.length) {
    const outside = linksOutside(text, rules.linkOrigins)
    if (outside.length > 0)
      return `links outside ${rules.linkOrigins.join(', ')} are not allowed on this board: ${outside.join(', ')}. Remove them and send again.`
  }
  const phrase = rules.blockedPhrases?.length ? blockedPhraseIn(text, rules.blockedPhrases) : undefined
  if (phrase)
    return `"${phrase}" is a blocked phrase on this board. Rewrite the text without it and send again.`
  return undefined
}
