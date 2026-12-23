import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useI18n } from '../i18n.js'
import { Icon } from './icons.js'
import { Popover } from './popover.js'
import { type SearchItem, SearchList } from './search-list.js'

export interface PropertyOption {
  key: string
  text: string
  glyph?: ReactNode
}

export function PriorityGlyph({ level }: { level: 'high' | 'medium' | 'low' }) {
  const filled = level === 'high' ? 3 : level === 'medium' ? 2 : 1
  return (
    <svg className="priority-glyph" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {[0, 1, 2].map((bar) => (
        <rect
          key={bar}
          x={1.5 + bar * 4.25}
          y={9 - bar * 3}
          width="2.75"
          height={3.5 + bar * 3}
          rx="0.8"
          className={bar < filled ? 'on' : 'off'}
        />
      ))}
    </svg>
  )
}

export function TypeDot({ color }: { color?: string }) {
  return <span className="type-dot" style={{ background: color ?? 'var(--ink3)' }} aria-hidden="true" />
}

export function PropertyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="prop-row">
      <span className="prop-label">{label}</span>
      <div className="prop-cell">{children}</div>
    </div>
  )
}

function StaticValue({ glyph, text }: { glyph?: ReactNode; text: string }) {
  return (
    <div className="prop-static">
      {glyph ?? null}
      <span className="option-name" title={text}>
        {text}
      </span>
    </div>
  )
}

export function PropertySelect({
  label,
  value,
  options,
  placeholder,
  clearText,
  readOnly,
  chip,
  onChange,
}: {
  label: string
  value?: string
  options: PropertyOption[]
  placeholder?: string
  clearText?: string
  readOnly?: boolean
  chip?: boolean
  onChange: (next: string) => void | Promise<void>
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const selected = options.find((option) => option.key === value)

  const items: SearchItem[] = options.map((option) => ({
    key: option.key,
    text: option.text,
    render: (
      <>
        {option.glyph ?? null}
        <span className="option-name">{option.text}</span>
        {option.key === value ? <Icon name="check" size={14} /> : null}
      </>
    ),
  }))
  if (clearText && value) {
    items.unshift({
      key: '',
      text: clearText,
      render: <span className="option-name muted">{clearText}</span>,
    })
  }

  if (readOnly && chip) {
    return (
      <span className="choice-chip still">
        {selected?.glyph ?? null}
        <span className="option-name">{selected?.text ?? placeholder ?? t('common.none')}</span>
      </span>
    )
  }

  if (readOnly) {
    return (
      <PropertyRow label={label}>
        <StaticValue glyph={selected?.glyph} text={selected?.text ?? placeholder ?? t('common.none')} />
      </PropertyRow>
    )
  }

  const picker = (
    <>
      <button
        ref={anchor}
        type="button"
        className={`${chip ? 'choice-chip' : 'prop-value'} ${selected ? '' : 'empty'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${selected?.text ?? placeholder ?? t('common.none')}`}
        onClick={() => setOpen(!open)}
      >
        {selected ? (
          <>
            {selected.glyph ?? null}
            <span className="option-name">{selected.text}</span>
          </>
        ) : (
          <span className="option-name">{placeholder ?? t('common.none')}</span>
        )}
      </button>
      {open ? (
        <Popover anchor={anchor} label={label} onClose={() => setOpen(false)}>
          <SearchList
            items={items}
            selectedKey={value}
            label={label}
            placeholder={t('prop.search')}
            emptyText={t('prop.noMatch')}
            onPick={(key) => {
              setOpen(false)
              anchor.current?.focus()
              if (key !== (value ?? '')) void onChange(key)
            }}
          />
        </Popover>
      ) : null}
    </>
  )

  return chip ? picker : <PropertyRow label={label}>{picker}</PropertyRow>
}

export function PropertyText({
  label,
  type = 'text',
  value,
  placeholder,
  readOnly,
  onSave,
}: {
  label: string
  type?: 'text' | 'date'
  value: string
  placeholder: string
  readOnly?: boolean
  onSave: (next: string) => void | Promise<void>
}) {
  const id = useId()
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <div className="prop-row">
      <label className="prop-label" htmlFor={id}>
        {label}
      </label>
      <div className="prop-cell">
        <input
          id={id}
          type={type}
          className="prop-input"
          placeholder={placeholder}
          readOnly={readOnly}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft.trim() !== value) void onSave(draft.trim())
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              setDraft(value)
              event.currentTarget.blur()
            }
          }}
        />
      </div>
    </div>
  )
}
