import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useState } from 'react'
import { Icon } from './icons.js'
import { Skeleton } from './ui.js'

export interface SearchItem {
  key: string
  text: string
  render: ReactNode
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const LIMIT = 80
const FEW = 7

export function SearchList({
  items,
  label,
  placeholder,
  emptyText,
  loading,
  selectedKey,
  notice,
  query: controlled,
  onQuery,
  onPick,
}: {
  items: SearchItem[]
  selectedKey?: string
  label: string
  placeholder: string
  emptyText: string
  loading?: boolean
  notice?: string
  query?: string
  onQuery?: (query: string) => void
  onPick: (key: string) => void
}) {
  const id = useId()
  const [own, setOwn] = useState('')
  const query = controlled ?? own
  const setQuery = onQuery ?? setOwn
  const filters = controlled === undefined
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      items.findIndex((item) => item.key === selectedKey),
    ),
  )
  const shown = useMemo(() => {
    const needle = filters ? normalize(query) : ''
    return items.filter((item) => !needle || normalize(item.text).includes(needle)).slice(0, LIMIT)
  }, [items, query, filters])
  const current = Math.min(active, Math.max(shown.length - 1, 0))

  useEffect(() => {
    document.getElementById(`${id}-${current}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, current])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive(Math.min(current + 1, shown.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(Math.max(current - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const item = shown[current]
      if (item) onPick(item.key)
    }
  }

  return (
    <div className={`search-list ${filters && items.length <= FEW ? 'few' : ''}`}>
      <div className="search-list-input">
        <Icon name="search" size={14} />
        <input
          data-autofocus
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={shown[current] ? `${id}-${current}` : undefined}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="search-list-options" role="listbox" id={`${id}-list`} aria-label={label}>
        {notice && !loading ? <div className="search-list-empty">{notice}</div> : null}
        {loading ? (
          ['l1', 'l2', 'l3'].map((key) => (
            <div className="search-option" key={key} aria-hidden="true">
              <Skeleton width={22} height={22} round />
              <Skeleton width="60%" />
            </div>
          ))
        ) : shown.length === 0 ? (
          notice ? null : (
            <div className="search-list-empty">{emptyText}</div>
          )
        ) : (
          shown.map((item, index) => (
            <div
              key={item.key}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              data-chosen={item.key === selectedKey || undefined}
              className={`search-option ${index === current ? 'active' : ''}`}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(item.key)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') onPick(item.key)
              }}
            >
              {item.render}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
