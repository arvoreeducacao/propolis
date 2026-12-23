import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCompact } from '../compact.js'
import { useI18n } from '../i18n.js'

interface Position {
  top: number
  left: number
  maxHeight: number
}

const GAP = 6
const MARGIN = 8

function place(anchor: HTMLElement, panel: HTMLElement, align: 'start' | 'end'): Position {
  const rect = anchor.getBoundingClientRect()
  const width = panel.offsetWidth
  const height = panel.scrollHeight
  const below = window.innerHeight - rect.bottom - GAP - MARGIN
  const above = rect.top - GAP - MARGIN
  const openAbove = height > below && above > below
  const room = openAbove ? above : below
  const shown = Math.min(height, room)
  const top = openAbove ? rect.top - GAP - shown : rect.bottom + GAP
  const preferred = align === 'end' ? rect.right - width : rect.left
  const left = Math.min(Math.max(MARGIN, preferred), window.innerWidth - width - MARGIN)
  return { top, left, maxHeight: room }
}

export function Popover({
  anchor,
  onClose,
  children,
  label,
  align = 'start',
  className,
}: {
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  children: ReactNode
  label: string
  align?: 'start' | 'end'
  className?: string
}) {
  const { t } = useI18n()
  const compact = useCompact()
  const panel = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<Position | undefined>(undefined)
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    const update = () => {
      if (!compact && anchor.current && panel.current)
        setPosition(place(anchor.current, panel.current, align))
    }
    update()
    const observer = new ResizeObserver(update)
    if (panel.current) observer.observe(panel.current)
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (compact || panel.current?.contains(target) || anchor.current?.contains(target)) return
      close.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close.current()
      anchor.current?.focus()
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [anchor, align, compact])

  const placed = compact || position !== undefined
  useEffect(() => {
    if (!placed) return
    if (compact && window.matchMedia('(pointer: coarse)').matches) {
      panel.current?.focus({ preventScroll: true })
      return
    }
    const focusable = panel.current?.querySelector<HTMLElement>('[data-autofocus], input, button, [tabindex]')
    focusable?.focus({ preventScroll: true })
  }, [placed, compact])

  if (compact) {
    return createPortal(
      <>
        <button
          type="button"
          className="veil popover-veil"
          aria-label={t('common.close')}
          tabIndex={-1}
          onClick={onClose}
        />
        <div
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          tabIndex={-1}
          className={`popover from-below ${className ?? ''}`}
        >
          <div className="popover-title" aria-hidden="true">
            {label}
          </div>
          {children}
        </div>
      </>,
      document.body,
    )
  }

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      className={`popover ${className ?? ''}`}
      style={
        position
          ? { top: position.top, left: position.left, maxHeight: position.maxHeight }
          : { top: 0, left: 0, visibility: 'hidden' }
      }
    >
      {children}
    </div>,
    document.body,
  )
}
