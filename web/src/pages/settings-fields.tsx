import { type KeyboardEvent, useId, useState } from 'react'
import { repairConditions } from '../../../src/domain/field-rules.js'
import type { Board } from '../api.js'
import { Icon, type IconName } from '../components/icons.js'
import { Toggle } from '../components/ui.js'
import { optionValue, uniqueKey } from '../format.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { ListSettings, ScopeEditor } from './settings-field-scope.js'

type Settings = Board['settings']
type Field = Settings['fields'][number]
type Source = NonNullable<Field['source']>
type Option = { value: string; label: string }

const KINDS: Field['kind'][] = ['select', 'text', 'date', 'person', 'record', 'list', 'file']
const KIND_ICON: Record<Field['kind'], IconName> = {
  select: 'list',
  text: 'text',
  date: 'calendar',
  file: 'paperclip',
  person: 'user',
  record: 'link',
  list: 'rows',
}

export function FieldsSection({
  settings,
  onChange,
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
}) {
  const { t } = useI18n()
  const [openKey, setOpenKey] = useState<string | undefined>(undefined)
  const { fields } = settings

  const update = (index: number, patch: Partial<Field>) =>
    onChange({
      fields: repairConditions(
        fields.map((field, position) => (position === index ? { ...field, ...patch } : field)),
      ),
    })

  const remove = (index: number) => {
    const removed = fields[index]
    onChange({
      fields: repairConditions(fields.filter((_, position) => position !== index)),
      defaultGroupBy: settings.defaultGroupBy === removed?.key ? undefined : settings.defaultGroupBy,
    })
  }

  const add = () => {
    const key = uniqueKey(
      'field',
      fields.map((field) => field.key),
    )
    onChange({ fields: [...fields, { key, label: t('settings.fields.newLabel'), kind: 'text' }] })
    setOpenKey(key)
  }

  return (
    <div className="list">
      {fields.map((field, index) => (
        <FieldRow
          key={field.key}
          field={field}
          others={fields.filter((candidate) => candidate.key !== field.key)}
          types={settings.types}
          open={openKey === field.key}
          groupsByDefault={settings.defaultGroupBy === field.key}
          onToggle={() => setOpenKey(openKey === field.key ? undefined : field.key)}
          onChange={(patch) => update(index, patch)}
          onDefaultGroup={(on) => onChange({ defaultGroupBy: on ? field.key : undefined })}
          onRemove={() => remove(index)}
        />
      ))}
      <button type="button" className="add-row" onClick={add}>
        <Icon name="plus" size={14} />
        {t('settings.fields.add')}
      </button>
    </div>
  )
}

function FieldRow({
  field,
  others,
  types,
  open,
  groupsByDefault,
  onToggle,
  onChange,
  onDefaultGroup,
  onRemove,
}: {
  field: Field
  others: Field[]
  types: Settings['types']
  open: boolean
  groupsByDefault: boolean
  onToggle: () => void
  onChange: (patch: Partial<Field>) => void
  onDefaultGroup: (on: boolean) => void
  onRemove: () => void
}) {
  const { t, plural } = useI18n()
  const id = useId()
  const isList = field.kind === 'select'

  const summary = [
    t(`kind.${field.kind}` as MessageKey),
    isList ? plural('settings.fields.optionCount', field.options?.length ?? 0) : undefined,
    field.kind === 'list'
      ? plural('settings.fields.columnCount', field.list?.columns.length ?? 0)
      : undefined,
    field.types
      ? types
          .filter((type) => field.types?.includes(type.key))
          .map((type) => type.label)
          .join(', ') || t('settings.fields.noType')
      : undefined,
    field.required ? t('settings.fields.required') : undefined,
    field.wakesAgent ? t('settings.fields.wakesAgent') : undefined,
    groupsByDefault
      ? t('settings.fields.default')
      : field.groupable
        ? t('settings.fields.groupable')
        : undefined,
  ].filter(Boolean)

  const changeKind = (kind: Field['kind']) => {
    if (kind === field.kind) return
    onChange({
      kind,
      groupable: kind === 'select' ? field.groupable : undefined,
      options: kind === 'select' ? (field.options ?? []) : undefined,
      source: kind === 'record' ? (field.source ?? { url: '' }) : undefined,
      list:
        kind === 'list'
          ? (field.list ?? {
              columns: [{ key: 'name', label: t('settings.fields.newColumn'), kind: 'text', required: true }],
            })
          : undefined,
    })
    if (kind !== 'select' && groupsByDefault) onDefaultGroup(false)
  }

  return (
    <div className={`field-item ${open ? 'open' : ''}`}>
      <button
        type="button"
        className="field-summary"
        aria-expanded={open}
        aria-controls={`${id}-detail`}
        onClick={onToggle}
      >
        <span className="row-icon">
          <Icon name={KIND_ICON[field.kind]} size={15} />
        </span>
        <span className="field-summary-text">
          <span className="row-title">{field.label || t('settings.fields.unnamed')}</span>
          <span className="row-sub">{summary.join(' · ')}</span>
        </span>
        <Icon name="caret-right" size={14} />
      </button>
      {open ? (
        <div className="field-detail" id={`${id}-detail`}>
          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-label`}>
              {t('settings.fields.label')}
            </label>
            <input
              id={`${id}-label`}
              className="input"
              value={field.label}
              onChange={(event) => onChange({ label: event.target.value })}
            />
          </div>
          <div className="form-field">
            <span className="form-label" id={`${id}-kind`}>
              {t('settings.fields.kind')}
            </span>
            <fieldset className="segmented kind-choice" aria-labelledby={`${id}-kind`}>
              {KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={field.kind === kind}
                  className={field.kind === kind ? 'on' : ''}
                  onClick={() => changeKind(kind)}
                >
                  <Icon name={KIND_ICON[kind]} size={13} />
                  {t(`kind.${kind}` as MessageKey)}
                </button>
              ))}
            </fieldset>
          </div>
          {isList ? (
            <div className="form-field">
              <span className="form-label" id={`${id}-options`}>
                {t('settings.fields.optionsTitle')}
              </span>
              <OptionChips
                labelledBy={`${id}-options`}
                options={field.options ?? []}
                onChange={(options) => onChange({ options })}
              />
            </div>
          ) : null}
          {field.kind === 'record' ? (
            <SourceEditor
              field={field}
              others={others}
              source={field.source ?? { url: '' }}
              onChange={(source) => onChange({ source })}
            />
          ) : null}
          {field.kind === 'list' && field.list ? (
            <ListSettings list={field.list} onChange={(list) => onChange({ list })} />
          ) : null}
          <ScopeEditor field={field} others={others} types={types} onChange={onChange} />
          <div className="switches">
            <SwitchRow
              label={t('settings.fields.required')}
              hint={t(
                field.kind === 'list' ? 'settings.fields.requiredHintList' : 'settings.fields.requiredHint',
              )}
              checked={Boolean(field.required)}
              onChange={(required) => onChange({ required })}
            />
            <SwitchRow
              label={t('settings.fields.wakesAgent')}
              hint={t('settings.fields.wakesAgentHint')}
              checked={Boolean(field.wakesAgent)}
              onChange={(wakesAgent) => onChange({ wakesAgent })}
            />
            {isList ? (
              <SwitchRow
                label={t('settings.fields.groupable')}
                hint={t('settings.fields.groupableHint')}
                checked={Boolean(field.groupable)}
                onChange={(groupable) => {
                  onChange({ groupable })
                  if (!groupable && groupsByDefault) onDefaultGroup(false)
                }}
              />
            ) : null}
            {isList && field.groupable ? (
              <SwitchRow
                label={t('settings.fields.default')}
                hint={t('settings.fields.defaultHint')}
                checked={groupsByDefault}
                onChange={onDefaultGroup}
              />
            ) : null}
          </div>
          <div className="field-detail-foot">
            <button type="button" className="text-danger" onClick={onRemove}>
              <Icon name="trash" size={14} />
              {t('settings.fields.remove')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function SourceEditor({
  field,
  others,
  source,
  onChange,
}: {
  field: Field
  others: Field[]
  source: Source
  onChange: (source: Source) => void
}) {
  const { t } = useI18n()
  const id = useId()
  const targets = others.filter((candidate) => candidate.kind === 'text')
  return (
    <>
      <div className="form-field">
        <label className="form-label" htmlFor={`${id}-url`}>
          {t('settings.fields.sourceUrl')}
        </label>
        <input
          id={`${id}-url`}
          className="input"
          type="url"
          value={source.url}
          onChange={(event) => onChange({ ...source, url: event.target.value })}
        />
      </div>
      <div className="form-field">
        <label className="form-label" htmlFor={`${id}-token`}>
          {t('settings.fields.sourceToken')}
        </label>
        <input
          id={`${id}-token`}
          className="input"
          placeholder={`PROPOLIS_RECORDS_${field.key.toUpperCase()}_TOKEN`}
          value={source.tokenEnv ?? ''}
          onChange={(event) => onChange({ ...source, tokenEnv: event.target.value.trim() || undefined })}
        />
      </div>
      <div className="form-field">
        <label className="form-label" htmlFor={`${id}-id`}>
          {t('settings.fields.sourceId')}
        </label>
        <select
          id={`${id}-id`}
          className="input"
          value={source.idField ?? ''}
          onChange={(event) => onChange({ ...source, idField: event.target.value || undefined })}
        >
          <option value="">{t('common.none')}</option>
          {targets.map((target) => (
            <option key={target.key} value={target.key}>
              {target.label}
            </option>
          ))}
        </select>
      </div>
    </>
  )
}

export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="switch-row">
      <div>
        <div className="switch-title">{label}</div>
        <div className="field-hint">{hint}</div>
      </div>
      <Toggle checked={checked} label={label} onChange={onChange} />
    </div>
  )
}

export function OptionChips({
  options,
  labelledBy,
  label,
  onChange,
}: {
  options: Option[]
  labelledBy?: string
  label?: string
  onChange: (options: Option[]) => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState('')

  const addLabels = (raw: string) => {
    const next = [...options]
    for (const label of raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)) {
      if (next.some((option) => option.label.toLowerCase() === label.toLowerCase())) continue
      next.push({
        value: optionValue(
          label,
          next.map((option) => option.value),
        ),
        label,
      })
    }
    if (next.length !== options.length) onChange(next)
    setDraft('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      addLabels(draft)
    } else if (event.key === 'Backspace' && !draft && options.length > 0) {
      onChange(options.slice(0, -1))
    }
  }

  return (
    <fieldset className="option-chips" aria-labelledby={labelledBy} aria-label={label}>
      {options.map((option) => (
        <span className="option-chip" key={option.value}>
          {option.label}
          <button
            type="button"
            aria-label={`${t('common.remove')}: ${option.label}`}
            onClick={() => onChange(options.filter((candidate) => candidate.value !== option.value))}
          >
            <Icon name="x" size={12} />
          </button>
        </span>
      ))}
      <input
        aria-label={t('settings.fields.addOption')}
        placeholder={options.length ? t('settings.fields.addOption') : t('settings.fields.firstOption')}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => addLabels(draft)}
      />
    </fieldset>
  )
}
