import { useEffect, useState } from 'react'
import { emojiGlyph, emojiNames } from '../../src/domain/emoji.js'

const EMPTY: ReadonlyMap<string, string> = new Map()

let names: ReadonlyMap<string, string> | undefined
let loading: Promise<ReadonlyMap<string, string>> | undefined

function load(): Promise<ReadonlyMap<string, string>> {
  loading ??= import('emojibase-data/en/shortcodes/iamcal.json').then((module) => {
    names = emojiNames(module.default)
    return names
  })
  return loading
}

export function useEmoji(): (name: string) => string | undefined {
  const [known, setKnown] = useState(names ?? EMPTY)
  useEffect(() => {
    let mounted = true
    load()
      .then((loaded) => {
        if (mounted) setKnown(loaded)
      })
      .catch(() => {
        loading = undefined
      })
    return () => {
      mounted = false
    }
  }, [])
  return (name) => emojiGlyph(known, name)
}
