import { useEffect, useRef, useState } from 'react'
import { type FoundRecord, linkedFields } from '../../../src/domain/record-fields.js'
import type { Board } from '../api.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Popover } from './popover.js'
import { PropertyRow } from './property.js'
import { type SearchItem, SearchList } from './search-list.js'

type Field = Board['settings']['fields'][number]
type Fields = Record<string, string>

const SEARCH_DELAY_MS = 250
const MIN_QUERY = 2
const FREE_TEXT = 'text:'

function RecordSearch({
  boardId,
  field,
  value,
  onPick,
}: {
  boardId: string
  field: Field
  value?: string
  onPick: (fields: Fields) => void
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState('')
  const typed = query.trim()
  const unlinked = Object.fromEntries(linkedFields(field).map((key) => [key, '']))

  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed.length >= MIN_QUERY ? typed : ''), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed])

  const found = useApi<FoundRecord[]>(
    asked
      ? `/boards/${encodeURIComponent(boardId)}/fields/${encodeURIComponent(field.key)}/records?q=${encodeURIComponent(asked)}`
      : null,
  )
  const records = asked ? (found.data ?? []) : []
  const waiting = typed.length >= MIN_QUERY && (typed !== asked || found.loading)
  const items: SearchItem[] = records.map((record) => ({
    key: record.id,
    text: record.label,
    render: (
      <span className="record-option">
        <span className="option-name">{record.label}</span>
        {record.hint ? <span className="record-hint">{record.hint}</span> : null}
      </span>
    ),
  }))
  if (typed.length >= MIN_QUERY && !waiting) {
    const text = t('record.useText', { text: typed })
    items.push({ key: FREE_TEXT, text, render: <span className="option-name muted">{text}</span> })
  }
  if (!typed && value) {
    items.push({
      key: '',
      text: t('common.none'),
      render: <span className="option-name muted">{t('common.none')}</span>,
    })
  }
  const notice =
    typed.length < MIN_QUERY
      ? t('record.typeMore')
      : found.error
        ? t('record.failed')
        : records.length === 0 && !waiting
          ? t('record.none')
          : undefined

  return (
    <SearchList
      items={items}
      label={field.label}
      placeholder={t('record.search')}
      emptyText={t('record.typeMore')}
      notice={notice}
      loading={waiting}
      query={query}
      onQuery={setQuery}
      onPick={(key) => {
        if (key === FREE_TEXT) return onPick({ ...unlinked, [field.key]: typed })
        if (key === '') return onPick({ ...unlinked, [field.key]: '' })
        const record = records.find((candidate) => candidate.id === key)
        if (record) onPick(record.fields)
      }}
    />
  )
}

export function PropertyRecord({
  boardId,
  field,
  value,
  readOnly,
  onChange,
}: {
  boardId: string
  field: Field
  value?: string
  readOnly?: boolean
  onChange: (fields: Fields) => void | Promise<void>
}) {
  const { t } = useI18n()
  if (readOnly) {
    return (
      <PropertyRow label={field.label}>
        <div className="prop-static">
          <span className="option-name">{value ?? t('prop.empty')}</span>
        </div>
      </PropertyRow>
    )
  }
  return (
    <PropertyRow label={field.label}>
      <RecordButton
        className={`prop-value record-value ${value ? '' : 'empty'}`}
        placeholder={t('prop.empty')}
        boardId={boardId}
        field={field}
        value={value}
        onChange={onChange}
      />
    </PropertyRow>
  )
}

export function RecordInput({
  id,
  boardId,
  field,
  value,
  onChange,
}: {
  id: string
  boardId: string
  field: Field
  value: string
  onChange: (fields: Fields) => void
}) {
  const { t } = useI18n()
  return (
    <RecordButton
      id={id}
      className={`input record-input ${value ? '' : 'empty'}`}
      placeholder={t('record.search')}
      boardId={boardId}
      field={field}
      value={value || undefined}
      onChange={onChange}
    />
  )
}

function RecordButton({
  id,
  className,
  placeholder,
  boardId,
  field,
  value,
  onChange,
}: {
  id?: string
  className: string
  placeholder: string
  boardId: string
  field: Field
  value?: string
  onChange: (fields: Fields) => void | Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={anchor}
        id={id}
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${field.label}: ${value ?? placeholder}`}
        title={value}
        onClick={() => setOpen(!open)}
      >
        <span className="option-name">{value ?? placeholder}</span>
      </button>
      {open ? (
        <Popover anchor={anchor} label={field.label} onClose={() => setOpen(false)}>
          <RecordSearch
            boardId={boardId}
            field={field}
            value={value}
            onPick={(fields) => {
              setOpen(false)
              anchor.current?.focus()
              void onChange(fields)
            }}
          />
        </Popover>
      ) : null}
    </>
  )
}
