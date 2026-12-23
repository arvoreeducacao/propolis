import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useCompact } from '../compact.js'
import { useGrow } from '../draft.js'

export function Composer({
  label,
  placeholder,
  sendText,
  value,
  sending,
  onChange,
  onSend,
  children,
}: {
  label: string
  placeholder: string
  sendText: string
  value: string
  sending: boolean
  onChange: (next: string) => void
  onSend: () => Promise<void>
  children?: ReactNode
}) {
  const compact = useCompact()
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [writing, setWriting] = useState(false)
  const open = !compact || writing || value.trim() !== ''
  useGrow(field, value, compact)

  useEffect(() => {
    if (!writing) return
    const leave = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setWriting(false)
    }
    document.addEventListener('click', leave)
    document.addEventListener('focusin', leave)
    return () => {
      document.removeEventListener('click', leave)
      document.removeEventListener('focusin', leave)
    }
  }, [writing])

  const send = async () => {
    await onSend()
    if (!compact) return
    const scroller = box.current?.closest('.request-body')
    scroller?.scrollTo({ top: scroller.scrollHeight })
  }

  return (
    <div className="composer" ref={box}>
      <textarea
        ref={field}
        aria-label={label}
        placeholder={placeholder}
        rows={compact ? 1 : 3}
        value={value}
        onFocus={() => setWriting(true)}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void send()
          }
        }}
      />
      {open ? (
        <div className="composer-foot">
          {children}
          <span className="spacer" />
          <button
            type="button"
            className="button small primary"
            disabled={!value.trim() || sending}
            onClick={send}
          >
            {sendText}
          </button>
        </div>
      ) : null}
    </div>
  )
}
