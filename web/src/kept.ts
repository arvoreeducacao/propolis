import { type RefCallback, type UIEvent, useCallback, useEffect, useState } from 'react'
import { useCompact } from './compact.js'
import { useRouter } from './router.js'

const memory = new Map<string, unknown>()

export function useKept<T>(key: string, initial: T): [T, (next: T) => void] {
  const { returned } = useRouter()
  const compact = useCompact()
  const [value, setValue] = useState<T>(() =>
    compact && returned && memory.has(key) ? (memory.get(key) as T) : initial,
  )
  useEffect(() => {
    memory.set(key, value)
  }, [key, value])
  return [value, setValue]
}

export function useKeptScroll(key: string): {
  ref: RefCallback<HTMLElement>
  onScroll: (event: UIEvent<HTMLElement>) => void
} {
  const { returned } = useRouter()
  const compact = useCompact()
  const [offset] = useState(() => (compact && returned ? (memory.get(key) as number | undefined) : undefined))
  const ref = useCallback(
    (element: HTMLElement | null) => {
      if (element && offset) element.scrollTop = offset
    },
    [offset],
  )
  const onScroll = useCallback(
    (event: UIEvent<HTMLElement>) => {
      memory.set(key, event.currentTarget.scrollTop)
    },
    [key],
  )
  return { ref, onScroll }
}
