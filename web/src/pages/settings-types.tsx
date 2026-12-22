import { useId, useState } from 'react'
import type { Board } from '../api.js'
import { Icon } from '../components/icons.js'
import { nextTypeColor, SwatchPicker } from '../components/swatch-picker.js'
import { uniqueKey } from '../format.js'
import { useI18n } from '../i18n.js'
import { SwitchRow } from './settings-fields.js'
import { PersonPicker } from './settings-slack.js'

type Settings = Board['settings']
type RequestType = Settings['types'][number]

export function TypesSection({
  settings,
  onChange,
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
}) {
  const { t } = useI18n()
  const { types, fields } = settings
  const update = (index: number, patch: Partial<RequestType>) =>
    onChange({ types: types.map((type, position) => (position === index ? { ...type, ...patch } : type)) })
  const remove = (key: string) =>
    onChange({
      types: types.filter((type) => type.key !== key),
      ...(fields.some((field) => field.types?.includes(key))
        ? {
            fields: fields.map((field) =>
              field.types ? { ...field, types: field.types.filter((candidate) => candidate !== key) } : field,
            ),
          }
        : {}),
    })

  return (
    <div className="list">
      {types.map((type, index) => (
        <TypeRow
          key={type.key}
          type={type}
          onChange={(patch) => update(index, patch)}
          onRemove={() => remove(type.key)}
        />
      ))}
      <button
        type="button"
        className="add-row"
        onClick={() =>
          onChange({
            types: [
              ...types,
              {
                key: uniqueKey(
                  'type',
                  types.map((type) => type.key),
                ),
                label: t('settings.types.add'),
                color: nextTypeColor(types.map((type) => type.color)),
              },
            ],
          })
        }
      >
        <Icon name="plus" size={14} />
        {t('settings.types.add')}
      </button>
    </div>
  )
}

function TypeRow({
  type,
  onChange,
  onRemove,
}: {
  type: RequestType
  onChange: (patch: Partial<RequestType>) => void
  onRemove: () => void
}) {
  const { t } = useI18n()
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div className="type-item">
      <div className="row edit-row type-row">
        <SwatchPicker
          value={type.color}
          label={`${t('settings.types.color')}: ${type.label}`}
          onChange={(color) => onChange({ color })}
        />
        <input
          className="input"
          aria-label={t('settings.types.label')}
          value={type.label}
          onChange={(event) => onChange({ label: event.target.value })}
        />
        <PersonPicker
          value={type.ownerId}
          label={`${t('settings.types.owner')}: ${type.label}`}
          emptyLabel={t('settings.types.noOwner')}
          onChange={(ownerId) => onChange({ ownerId: ownerId || undefined })}
        />
        <button
          type="button"
          className={`icon-button type-form ${open ? 'open' : ''}`}
          aria-label={t('settings.types.form', { type: type.label })}
          title={t('settings.types.form', { type: type.label })}
          aria-expanded={open}
          aria-controls={`${id}-form`}
          onClick={() => setOpen(!open)}
        >
          <Icon name="caret-right" size={14} />
        </button>
        <button
          type="button"
          className="icon-button type-remove"
          aria-label={`${t('common.remove')}: ${type.label}`}
          onClick={onRemove}
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
      {open ? (
        <div className="field-detail" id={`${id}-form`}>
          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-title`}>
              {t('settings.types.fixedTitle')}
            </label>
            <input
              id={`${id}-title`}
              className="input"
              maxLength={200}
              aria-describedby={`${id}-title-hint`}
              value={type.fixedTitle ?? ''}
              onChange={(event) => onChange({ fixedTitle: event.target.value || undefined })}
            />
            <div className="field-hint" id={`${id}-title-hint`}>
              {t('settings.types.fixedTitleHint')}
            </div>
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-note`}>
              {t('settings.types.note')}
            </label>
            <input
              id={`${id}-note`}
              className="input"
              maxLength={300}
              value={type.note ?? ''}
              onChange={(event) => onChange({ note: event.target.value || undefined })}
            />
          </div>
          <div className="switches">
            <SwitchRow
              label={t('settings.types.hideDescription')}
              hint={t('settings.types.hideDescriptionHint')}
              checked={Boolean(type.hideDescription)}
              onChange={(hideDescription) => onChange({ hideDescription: hideDescription || undefined })}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
