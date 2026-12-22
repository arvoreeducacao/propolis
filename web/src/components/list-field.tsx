import { useEffect, useRef, useState } from 'react'
import {
  cellIssue,
  type FieldIssueCode,
  type ListItem,
  listBounds,
  listIssues,
  listRows,
  MAX_CELL_LENGTH,
  readList,
  shownColumns,
  startingList,
  writeList,
} from '../../../src/domain/field-rules.js'
import type { Board } from '../api.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Icon } from './icons.js'

type Field = Board['settings']['fields'][number]
type Column = NonNullable<Field['list']>['columns'][number]

interface Row {
  id: number
  item: ListItem
}

const CELL_ISSUE: Partial<Record<FieldIssueCode, MessageKey>> = {
  required: 'field.required',
  email: 'field.email',
  option: 'field.required',
  too_long: 'field.tooLong',
}

export function listCellId(fieldId: string, item: number, column: string): string {
  return `${fieldId}-${item}-${column}`
}

export function firstListProblem(fieldId: string, field: Field, value: string): string | undefined {
  const issue = value ? listIssues(field, value)[0] : undefined
  if (!issue) return undefined
  return issue.item === undefined || !issue.column ? fieldId : listCellId(fieldId, issue.item, issue.column)
}

export function FieldError({ id, text }: { id: string; text: string }) {
  return (
    <p className="field-error" id={id}>
      <Icon name="warning" size={14} />
      {text}
    </p>
  )
}

function useItemLabel(field: Field): string {
  const { t } = useI18n()
  return field.list?.itemLabel || t('list.item')
}

export function ListEditor({
  id,
  field,
  value,
  attempts,
  onChange,
}: {
  id: string
  field: Field
  value: string
  attempts: number
  onChange: (value: string) => void
}) {
  const { t } = useI18n()
  const itemLabel = useItemLabel(field)
  const { min, max } = listBounds(field)
  const columns = field.list?.columns ?? []
  const nextId = useRef(0)
  const focusNext = useRef<string | undefined>(undefined)
  const toRow = (item: ListItem): Row => {
    nextId.current += 1
    return { id: nextId.current, item }
  }
  const [rows, setRows] = useState<Row[]>(() => (readList(value || startingList(field)) ?? []).map(toRow))
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [checked, setChecked] = useState<{ attempts: number; rows: ReadonlySet<number> }>(() => ({
    attempts,
    rows: new Set(),
  }))
  if (checked.attempts !== attempts) setChecked({ attempts, rows: new Set(rows.map((row) => row.id)) })
  const floor = field.required ? min : 0
  const full = rows.length >= max

  useEffect(() => {
    if (!focusNext.current) return
    document.getElementById(focusNext.current)?.focus()
    focusNext.current = undefined
  })

  const update = (next: Row[]) => {
    setRows(next)
    onChange(writeList(next.map((row) => row.item)))
  }

  const add = () => {
    const missing = Math.max(1, min - rows.length)
    const first = columns[0]
    if (first) focusNext.current = listCellId(id, rows.length, first.key)
    update([...rows, ...Array.from({ length: missing }, () => toRow({}))])
  }

  const remove = (index: number) => {
    const next = rows.filter((_, position) => position !== index)
    const first = columns[0]
    focusNext.current =
      next.length > 0 && first ? listCellId(id, Math.max(0, index - 1), first.key) : `${id}-add`
    update(next.length < min ? [] : next)
  }

  return (
    <section className="list-field" id={id} tabIndex={-1} aria-labelledby={`${id}-title`}>
      <h2 className="list-field-title" id={`${id}-title`}>
        {field.label}
      </h2>
      {rows.map((row, index) => (
        <fieldset className="list-item" key={row.id}>
          <legend>
            {itemLabel} {index + 1}
          </legend>
          {rows.length > floor ? (
            <button
              type="button"
              className="list-item-remove"
              aria-label={t('list.remove', { item: `${itemLabel} ${index + 1}` })}
              onClick={() => remove(index)}
            >
              <Icon name="trash" size={14} />
              {t('common.remove')}
            </button>
          ) : null}
          <div className="list-item-cells">
            {columns.map((column) => {
              const current = row.item[column.key] ?? ''
              const touched = current.trim() !== '' && left.has(`${row.id}:${column.key}`)
              return (
                <ListCell
                  key={column.key}
                  id={listCellId(id, index, column.key)}
                  column={column}
                  value={current}
                  issue={checked.rows.has(row.id) || touched ? cellIssue(column, current) : undefined}
                  onLeave={() => setLeft(new Set(left).add(`${row.id}:${column.key}`))}
                  onChange={(next) =>
                    update(
                      rows.map((other) =>
                        other.id === row.id
                          ? { ...other, item: { ...other.item, [column.key]: next } }
                          : other,
                      ),
                    )
                  }
                />
              )
            })}
          </div>
        </fieldset>
      ))}
      <div className="list-field-foot">
        <button type="button" id={`${id}-add`} className="button small" disabled={full} onClick={add}>
          <Icon name="plus" size={14} />
          {t('list.add', { item: itemLabel.toLowerCase() })}
        </button>
        <span className="muted small-text" role="status">
          {full ? t('list.full', { max }) : t('list.count', { n: rows.length, max })}
        </span>
      </div>
    </section>
  )
}

function ListCell({
  id,
  column,
  value,
  issue,
  onChange,
  onLeave,
}: {
  id: string
  column: Column
  value: string
  issue?: FieldIssueCode
  onChange: (value: string) => void
  onLeave: () => void
}) {
  const { t } = useI18n()
  const shared = {
    id,
    className: 'input',
    value,
    required: column.required,
    'aria-invalid': issue ? true : undefined,
    'aria-describedby': issue ? `${id}-error` : undefined,
    onBlur: onLeave,
  }
  return (
    <div className="field-group">
      <label className="label" htmlFor={id}>
        {column.label}
        {column.required ? '' : ` (${t('field.optional')})`}
      </label>
      {column.kind === 'select' ? (
        <select {...shared} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t('new.choose')}</option>
          {(column.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...shared}
          type={column.kind === 'email' ? 'email' : 'text'}
          autoComplete="off"
          autoCapitalize={column.kind === 'email' ? 'none' : undefined}
          spellCheck={false}
          maxLength={MAX_CELL_LENGTH}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {issue ? <FieldError id={`${id}-error`} text={t(CELL_ISSUE[issue] ?? 'field.required')} /> : null}
    </div>
  )
}

function CopyButton({ text, label, children }: { text: string; label: string; children?: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }
  return (
    <button
      type="button"
      className={children ? 'button small' : 'icon-button'}
      aria-label={copied ? t('common.copied') : label}
      title={children ? undefined : label}
      onClick={copy}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />
      {children ? (copied ? t('common.copied') : children) : null}
    </button>
  )
}

function CellText({ text }: { text: string }) {
  const at = text.lastIndexOf('@')
  if (at < 1) return text
  return (
    <>
      {text.slice(0, at)}
      <wbr />
      {text.slice(at)}
    </>
  )
}

export function RequestList({
  field,
  value,
  canEdit,
  onSave,
}: {
  field: Field
  value: string
  canEdit: boolean
  onSave: (value: string) => Promise<void>
}) {
  const { t } = useI18n()
  const itemLabel = useItemLabel(field)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const [attempts, setAttempts] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const items = readList(value) ?? []
  const rows = items.map((item, index) => ({ item, position: index + 1 }))
  const columns = shownColumns(field)
  const editorId = `list-${field.key}`

  const save = async () => {
    const next = draft ?? ''
    const problem = firstListProblem(editorId, field, next)
    if (problem) {
      setAttempts(attempts + 1)
      document.getElementById(problem)?.focus()
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await onSave(next)
      setDraft(undefined)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  if (draft !== undefined) {
    return (
      <div className="request-list">
        <ListEditor id={editorId} field={field} value={draft} attempts={attempts} onChange={setDraft} />
        {failed ? <FieldError id={`${editorId}-failed`} text={t('list.saveFailed')} /> : null}
        <div className="request-list-foot">
          <button
            type="button"
            className="button small"
            onClick={() => {
              setDraft(undefined)
              setFailed(false)
            }}
          >
            {t('common.cancel')}
          </button>
          <button type="button" className="button small primary" disabled={saving} onClick={save}>
            {t('settings.save')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <section className="request-list" aria-label={field.label}>
      <div className="request-list-head">
        <h2 className="list-field-title">{field.label}</h2>
        <span className="muted">{items.length}</span>
        <span className="spacer" />
        {items.length > 1 ? (
          <CopyButton text={listRows(field, items)} label={t('list.copyAll')}>
            {t('list.copyAll')}
          </CopyButton>
        ) : null}
        {canEdit ? (
          <button
            type="button"
            className="button small"
            aria-label={`${t('list.edit')}: ${field.label}`}
            onClick={() => setDraft(value || startingList(field))}
          >
            {t('list.edit')}
          </button>
        ) : null}
      </div>
      {items.length > 0 ? (
        <table>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} scope="col">
                  {column.label}
                </th>
              ))}
              <th>
                <span className="visually-hidden">{t('common.copy')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item, position }) => (
              <tr key={position}>
                {columns.map((column) => (
                  <td key={column.key} data-label={column.label}>
                    <CellText text={column.text(item)} />
                  </td>
                ))}
                <td className="request-list-copy">
                  <CopyButton
                    text={listRows(field, [item])}
                    label={t('list.copyOne', { item: `${itemLabel} ${position}` })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t('prop.empty')}</p>
      )}
    </section>
  )
}
