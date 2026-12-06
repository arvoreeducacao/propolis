import { type CSSProperties, useRef, useState } from 'react'
import { type MessageKey, useI18n } from '../i18n.js'
import { Icon } from './icons.js'
import { Popover } from './popover.js'

export const TYPE_COLORS = [
  { key: 'red', value: '#D65A44' },
  { key: 'orange', value: '#D9822B' },
  { key: 'yellow', value: '#C9A227' },
  { key: 'green', value: '#4E9F6B' },
  { key: 'teal', value: '#3A9A9A' },
  { key: 'blue', value: '#5B7FD6' },
  { key: 'violet', value: '#8172D8' },
  { key: 'pink', value: '#C8609A' },
  { key: 'brown', value: '#9C7A5B' },
  { key: 'gray', value: '#9A9AA3' },
] as const

export function nextTypeColor(used: string[]): string {
  const taken = new Set(used.map((color) => color.toUpperCase()))
  return (TYPE_COLORS.find((color) => !taken.has(color.value)) ?? TYPE_COLORS[TYPE_COLORS.length - 1]).value
}

export function SwatchPicker({
  value,
  label,
  onChange,
}: {
  value: string
  label: string
  onChange: (color: string) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const current = value.toUpperCase()

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="swatch-button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="swatch" style={{ background: value }} />
      </button>
      {open ? (
        <Popover anchor={anchor} label={label} onClose={() => setOpen(false)}>
          <div className="swatch-grid">
            {TYPE_COLORS.map((color) => {
              const selected = color.value === current
              return (
                <button
                  key={color.key}
                  type="button"
                  className="swatch-option"
                  style={{ '--swatch': color.value } as CSSProperties}
                  aria-label={t(`color.${color.key}` as MessageKey)}
                  aria-pressed={selected}
                  data-autofocus={selected ? '' : undefined}
                  onClick={() => {
                    onChange(color.value)
                    setOpen(false)
                  }}
                >
                  {selected ? <Icon name="check" size={14} /> : null}
                </button>
              )
            })}
          </div>
        </Popover>
      ) : null}
    </>
  )
}
