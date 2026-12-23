import { useRef } from 'react'
import { useCompact } from '../compact.js'
import { useDraft, useGrow } from '../draft.js'

export function TitleField({
  label,
  value,
  readOnly,
  oneLine,
  onSave,
}: {
  label: string
  value: string
  readOnly?: boolean
  oneLine?: boolean
  onSave: (next: string) => void
}) {
  const compact = useCompact()
  const [draft, setDraft] = useDraft(value)
  const field = useRef<HTMLTextAreaElement>(null)
  useGrow(field, draft, compact)

  const save = () => {
    const next = draft.trim()
    if (next && next !== value) onSave(next)
    else setDraft(value)
  }

  if (oneLine && !compact) {
    return (
      <input
        className="title-input"
        aria-label={label}
        value={draft}
        readOnly={readOnly}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
    )
  }

  return (
    <textarea
      ref={field}
      className="title-input"
      rows={1}
      enterKeyHint="done"
      aria-label={label}
      value={draft}
      readOnly={readOnly}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        event.currentTarget.blur()
      }}
    />
  )
}
