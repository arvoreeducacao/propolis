import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from 'react'

export interface PagerPage {
  key: string
  text: string
  tab: ReactNode
  content: ReactNode
}

const SETTLE_MS = 900

function smoothly(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

export function Pager({
  label,
  pages,
  active,
  onChange,
  offsets,
}: {
  label: string
  pages: PagerPage[]
  active: string
  onChange: (key: string) => void
  offsets?: Map<string, number>
}) {
  const id = useId()
  const track = useRef<HTMLDivElement>(null)
  const tabs = useRef<HTMLDivElement>(null)
  const heading = useRef<{ index: number; until: number } | undefined>(undefined)
  const index = Math.max(
    0,
    pages.findIndex((page) => page.key === active),
  )
  const latest = useRef(index)
  latest.current = index

  const align = useCallback((behavior: ScrollBehavior) => {
    const element = track.current
    if (element) element.scrollTo({ left: latest.current * element.clientWidth, behavior })
  }, [])

  const centerTab = useCallback((behavior: ScrollBehavior) => {
    const list = tabs.current
    const tab = list?.children[latest.current] as HTMLElement | undefined
    if (list && tab)
      list.scrollTo({ left: tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2, behavior })
  }, [])

  useLayoutEffect(() => {
    align('instant')
    centerTab('instant')
    if (!track.current) return
    for (const panel of track.current.children) {
      const offset = offsets?.get((panel as HTMLElement).dataset.page ?? '')
      if (offset) panel.scrollTop = offset
    }
    const observer = new ResizeObserver(() => align('instant'))
    observer.observe(track.current)
    return () => observer.disconnect()
  }, [align, centerTab, offsets])

  useEffect(() => {
    const element = track.current
    if (!element) return
    centerTab(smoothly())
    if (Math.round(element.scrollLeft / element.clientWidth) === index) return
    heading.current = { index, until: Date.now() + SETTLE_MS }
    align(smoothly())
  }, [index, align, centerTab])

  const onScroll = () => {
    const element = track.current
    if (!element || element.clientWidth === 0) return
    const shown = Math.round(element.scrollLeft / element.clientWidth)
    const target = heading.current
    if (target && target.index !== shown && Date.now() < target.until) return
    heading.current = undefined
    const page = pages[shown]
    if (page && page.key !== active) onChange(page.key)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    const next =
      event.key === 'Home' ? 0 : event.key === 'End' ? pages.length - 1 : step ? index + step : undefined
    const page = next === undefined ? undefined : pages[next]
    if (!page || next === undefined) return
    event.preventDefault()
    onChange(page.key)
    ;(tabs.current?.children[next] as HTMLElement | undefined)?.focus({ preventScroll: true })
  }

  return (
    <div className="pager">
      <div className="pager-tabs" role="tablist" aria-label={label} ref={tabs} onKeyDown={onKeyDown}>
        {pages.map((page, position) => (
          <button
            key={page.key}
            id={`${id}-tab-${position}`}
            type="button"
            role="tab"
            className="pager-tab"
            aria-selected={position === index}
            aria-controls={`${id}-page-${position}`}
            aria-label={page.text}
            tabIndex={position === index ? 0 : -1}
            onClick={() => onChange(page.key)}
          >
            {page.tab}
          </button>
        ))}
      </div>
      <div
        className="pager-track"
        ref={track}
        onScroll={onScroll}
        onTouchStart={() => {
          heading.current = undefined
        }}
      >
        {pages.map((page, position) => (
          <div
            key={page.key}
            id={`${id}-page-${position}`}
            data-page={page.key}
            className="pager-page"
            role="tabpanel"
            aria-labelledby={`${id}-tab-${position}`}
            inert={position !== index}
            onScroll={(event) => offsets?.set(page.key, event.currentTarget.scrollTop)}
          >
            {page.content}
          </div>
        ))}
      </div>
    </div>
  )
}
