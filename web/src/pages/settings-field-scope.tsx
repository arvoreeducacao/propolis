import { useId } from 'react'
import { MAX_LIST_ITEMS } from '../../../src/domain/field-rules.js'
import type { Board } from '../api.js'
import { Icon } from '../components/icons.js'
import { uniqueKey } from '../format.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { OptionChips } from './settings-fields.js'

type Settings = Board['settings']
type Field = Settings['fields'][number]
type List = NonNullable<Field['list']>
type Column = List['columns'][number]

const COLUMN_KINDS: Column['kind'][] = ['text', 'email', 'select']

function Choices({
  options,
  chosen,
  labelledBy,
  onChange,
}: {
  options: { value: string; label: string }[]
  chosen: string[]
  labelledBy: string
  onChange: (chosen: string[]) => void
}) {
  return (
    <fieldset className="choice-chips" aria-labelledby={labelledBy}>
      {options.map((option) => {
        const on = chosen.includes(option.value)
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            className={`choice-chip ${on ? 'on' : ''}`}
            onClick={() =>
              onChange(
                options
                  .map((candidate) => candidate.value)
                  .filter((value) => (value === option.value ? !on : chosen.includes(value))),
              )
            }
          >
            {option.label}
          </button>
        )
      })}
    </fieldset>
  )
}

export function ScopeEditor({
  field,
  others,
  types,
  onChange,
}: {
  field: Field
  others: Field[]
  types: Settings['types']
  onChange: (patch: Partial<Field>) => void
}) {
  const { t } = useI18n()
  const id = useId()
  const controls = others.filter(
    (candidate) => candidate.kind === 'select' && !candidate.when && (candidate.options?.length ?? 0) > 0,
  )
  const controlled = others.some((candidate) => candidate.when?.field === field.key)
  const control = controls.find((candidate) => candidate.key === field.when?.field)
  return (
    <>
      {types.length > 0 ? (
        <div className="form-field">
          <span className="form-label" id={`${id}-types`}>
            {t('settings.fields.types')}
          </span>
          <Choices
            labelledBy={`${id}-types`}
            options={types.map((type) => ({ value: type.key, label: type.label }))}
            chosen={field.types ?? types.map((type) => type.key)}
            onChange={(chosen) => onChange({ types: chosen.length === types.length ? undefined : chosen })}
          />
        </div>
      ) : null}
      {controls.length > 0 && !controlled ? (
        <div className="form-field">
          <label className="form-label" htmlFor={`${id}-when`}>
            {t('settings.fields.when')}
          </label>
          <select
            id={`${id}-when`}
            className="input"
            value={field.when?.field ?? ''}
            onChange={(event) => {
              const next = controls.find((candidate) => candidate.key === event.target.value)
              const first = next?.options?.[0]
              onChange({ when: next && first ? { field: next.key, values: [first.value] } : undefined })
            }}
          >
            <option value="">{t('settings.fields.always')}</option>
            {controls.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {t('settings.fields.whenIs', { field: candidate.label })}
              </option>
            ))}
          </select>
          {control ? (
            <Choices
              labelledBy={`${id}-when`}
              options={control.options ?? []}
              chosen={field.when?.values ?? []}
              onChange={(values) => {
                if (values.length > 0) onChange({ when: { field: control.key, values } })
              }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function keepGuide(column: Column, options: NonNullable<Column['options']>): Column['guide'] {
  if (!column.guide) return undefined
  const values = Object.entries(column.guide.values).filter(([value]) =>
    options.some((option) => option.value === value),
  )
  return { ...column.guide, values: Object.fromEntries(values) }
}

function GuideEditor({ column, onChange }: { column: Column; onChange: (guide: Column['guide']) => void }) {
  const { t } = useI18n()
  const id = useId()
  const { guide } = column
  return (
    <div className="column-guide">
      <label className="list-column-required">
        <input
          type="checkbox"
          checked={Boolean(guide)}
          onChange={(event) =>
            onChange(event.target.checked ? { label: t('settings.fields.guideName'), values: {} } : undefined)
          }
        />
        {t('settings.fields.guide')}
      </label>
      {guide ? (
        <>
          <p className="field-hint">{t('settings.fields.guideHint')}</p>
          <div className="column-guide-row">
            <label htmlFor={`${id}-label`}>{t('settings.fields.guideLabel')}</label>
            <input
              id={`${id}-label`}
              className="input"
              maxLength={80}
              value={guide.label}
              onChange={(event) => onChange({ ...guide, label: event.target.value })}
            />
          </div>
          {(column.options ?? []).map((option) => (
            <div className="column-guide-row" key={option.value}>
              <label htmlFor={`${id}-${option.value}`}>{option.label}</label>
              <input
                id={`${id}-${option.value}`}
                className="input"
                maxLength={120}
                value={guide.values[option.value] ?? ''}
                onChange={(event) =>
                  onChange({ ...guide, values: { ...guide.values, [option.value]: event.target.value } })
                }
              />
            </div>
          ))}
        </>
      ) : null}
    </div>
  )
}

export function ListSettings({ list, onChange }: { list: List; onChange: (list: List) => void }) {
  const { t } = useI18n()
  const id = useId()
  const updateColumn = (index: number, patch: Partial<Column>) =>
    onChange({
      ...list,
      columns: list.columns.map((column, position) =>
        position === index ? { ...column, ...patch } : column,
      ),
    })
  const bound = (key: 'min' | 'max', raw: string) => {
    const value = Number.parseInt(raw, 10)
    onChange({
      ...list,
      [key]: Number.isNaN(value) ? undefined : Math.min(Math.max(value, 1), MAX_LIST_ITEMS),
    })
  }
  return (
    <>
      <div className="list-bounds">
        <div className="form-field">
          <label className="form-label" htmlFor={`${id}-item`}>
            {t('settings.fields.itemLabel')}
          </label>
          <input
            id={`${id}-item`}
            className="input"
            maxLength={40}
            placeholder={t('list.item')}
            value={list.itemLabel ?? ''}
            onChange={(event) => onChange({ ...list, itemLabel: event.target.value || undefined })}
          />
        </div>
        {(['min', 'max'] as const).map((key) => (
          <div className="form-field" key={key}>
            <label className="form-label" htmlFor={`${id}-${key}`}>
              {t(`settings.fields.${key}`)}
            </label>
            <input
              id={`${id}-${key}`}
              className="input"
              type="number"
              min={1}
              max={MAX_LIST_ITEMS}
              value={list[key] ?? ''}
              onChange={(event) => bound(key, event.target.value)}
            />
          </div>
        ))}
      </div>
      <div className="form-field">
        <span className="form-label">{t('settings.fields.columns')}</span>
        <div className="switches list-columns">
          {list.columns.map((column, index) => (
            <div className="list-column" key={column.key}>
              <div className="list-column-head">
                <input
                  className="input"
                  aria-label={t('settings.fields.columnLabel')}
                  value={column.label}
                  onChange={(event) => updateColumn(index, { label: event.target.value })}
                />
                <select
                  className="input"
                  aria-label={`${t('settings.fields.columnKind')}: ${column.label}`}
                  value={column.kind}
                  onChange={(event) => {
                    const kind = event.target.value as Column['kind']
                    updateColumn(index, {
                      kind,
                      options: kind === 'select' ? (column.options ?? []) : undefined,
                      guide: kind === 'select' ? column.guide : undefined,
                    })
                  }}
                >
                  {COLUMN_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`column.${kind}` as MessageKey)}
                    </option>
                  ))}
                </select>
                <label className="list-column-required">
                  <input
                    type="checkbox"
                    checked={Boolean(column.required)}
                    onChange={(event) => updateColumn(index, { required: event.target.checked || undefined })}
                  />
                  {t('settings.fields.required')}
                </label>
                <button
                  type="button"
                  className="icon-button"
                  disabled={list.columns.length === 1}
                  aria-label={`${t('common.remove')}: ${column.label}`}
                  onClick={() =>
                    onChange({ ...list, columns: list.columns.filter((_, position) => position !== index) })
                  }
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
              {column.kind === 'select' ? (
                <>
                  <OptionChips
                    label={`${t('settings.fields.optionsTitle')}: ${column.label}`}
                    options={column.options ?? []}
                    onChange={(options) =>
                      updateColumn(index, { options, guide: keepGuide(column, options) })
                    }
                  />
                  <GuideEditor column={column} onChange={(guide) => updateColumn(index, { guide })} />
                </>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            className="add-row"
            onClick={() =>
              onChange({
                ...list,
                columns: [
                  ...list.columns,
                  {
                    key: uniqueKey(
                      'column',
                      list.columns.map((column) => column.key),
                    ),
                    label: t('settings.fields.newColumn'),
                    kind: 'text',
                  },
                ],
              })
            }
          >
            <Icon name="plus" size={14} />
            {t('settings.fields.addColumn')}
          </button>
        </div>
      </div>
    </>
  )
}
