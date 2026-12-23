import { type RefObject, useEffect, useLayoutEffect, useState } from 'react'

export function useDraft(value: string): [string, (next: string) => void] {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return [draft, setDraft]
}

const GROWS = CSS.supports('field-sizing', 'content')

export function useGrow(field: RefObject<HTMLTextAreaElement | null>, value: string, enabled: boolean): void {
  useLayoutEffect(() => {
    const element = field.current
    if (GROWS || !enabled || !element || element.value !== value) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [field, value, enabled])
}
