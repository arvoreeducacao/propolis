import { type ClipboardEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { fieldApplies, startingList } from '../../../src/domain/field-rules.js'
import { ApiError, api, type Board, type Request } from '../api.js'
import { useCompact } from '../compact.js'
import { Bar } from '../components/bar.js'
import { Icon } from '../components/icons.js'
import { FieldError, firstListProblem, ListEditor } from '../components/list-field.js'
import { RecordInput } from '../components/record-picker.js'
import { FormSkeleton } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useI18n } from '../i18n.js'
import { useRouter } from '../router.js'

const PRIORITIES = ['high', 'medium', 'low'] as const
const MAX_IMAGES = 5
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

const MAX_CHOICES = 5

type Field = Board['settings']['fields'][number]

interface PickedImage {
  file: File
  preview: string
}

export function NewRequestPage({ boardId: fixedBoard }: { boardId?: string } = {}) {
  const { t } = useI18n()
  const compact = useCompact()
  const { boards, reloadBoards, config } = useAppData()
  const { navigate, search } = useRouter()
  const requested = fixedBoard ?? search.get('board')
  const [boardId, setBoardId] = useState(requested ?? '')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState(search.get('type') ?? '')
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>('medium')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [issues, setIssues] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [images, setImages] = useState<PickedImage[]>([])
  const [rejected, setRejected] = useState(false)
  const [attempts, setAttempts] = useState(0)

  const previews = useRef<string[]>([])
  previews.current = images.map((image) => image.preview)

  useEffect(
    () => () => {
      for (const preview of previews.current) URL.revokeObjectURL(preview)
    },
    [],
  )

  const addImages = (files: File[]) => {
    const accepted = files.filter((file) => IMAGE_TYPES.includes(file.type) && file.size <= MAX_IMAGE_BYTES)
    const room = Math.max(0, MAX_IMAGES - images.length)
    const kept = accepted.slice(0, room)
    setRejected(kept.length < files.length)
    if (kept.length === 0) return
    setImages([...images, ...kept.map((file) => ({ file, preview: URL.createObjectURL(file) }))])
  }

  const removeImage = (preview: string) => {
    URL.revokeObjectURL(preview)
    setImages(images.filter((image) => image.preview !== preview))
    setRejected(false)
  }

  const pasteImages = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!config.imageUploads) return
    const files = Array.from(event.clipboardData.files)
    if (files.length === 0) return
    event.preventDefault()
    addImages(
      files.map((file, index) =>
        file.name ? file : new File([file], `image-${index + 1}.png`, { type: file.type }),
      ),
    )
  }

  const list = boards?.boards ?? []
  const board = list.find((candidate) => candidate.id === boardId) ?? list[0]
  if (!board) return <FormSkeleton />

  const definitions = board.settings.fields
  const chosenType = board.settings.types.find((candidate) => candidate.key === type)
  const asksTitle = !chosenType?.fixedTitle
  const asksDescription = !chosenType?.hideDescription
  const applied = definitions.filter((field) => fieldApplies(field, definitions, chosenType?.key, fields))
  const isMain = (field: Field) =>
    field.kind === 'list' ||
    Boolean(field.when) ||
    definitions.some((other) => other.when?.field === field.key && other.key !== field.key)
  const mainFields = applied.filter(isMain)
  const sideFields = applied.filter((field) => !isMain(field))
  const currentValue = (field: Field) => fields[field.key] || startingList(field)
  const inputId = (field: Field) => `new-field-${field.key}`
  const problemOf = (field: Field) => {
    if (field.kind === 'list') return firstListProblem(inputId(field), field, currentValue(field))
    return field.required && !currentValue(field) ? inputId(field) : undefined
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const problem = [...mainFields, ...sideFields].map(problemOf).find(Boolean)
    if (problem) {
      setAttempts(attempts + 1)
      document.getElementById(problem)?.focus()
      return
    }
    setBusy(true)
    setIssues([])
    try {
      const payload = {
        boardId: board.id,
        title: asksTitle ? title.trim() : undefined,
        description: (asksDescription && description.trim()) || undefined,
        type: chosenType?.key,
        priority,
        fields: Object.fromEntries(
          applied.map((field) => [field.key, currentValue(field)]).filter(([, value]) => value !== ''),
        ),
      }
      let body: unknown = payload
      if (asksDescription && images.length > 0) {
        const form = new FormData()
        form.set('request', JSON.stringify(payload))
        for (const image of images) form.append('images', image.file, image.file.name)
        body = form
      }
      const created = await api<Request>('/requests', { method: 'POST', body })
      await reloadBoards()
      navigate(`/r/${encodeURIComponent(created.id)}`, { replace: compact })
    } catch (error) {
      setIssues(error instanceof ApiError && error.issues.length > 0 ? error.issues : [t('new.error')])
      setBusy(false)
    }
  }

  const fieldControl = (field: Field) => (
    <FieldControl
      key={`${board.id}:${chosenType?.key ?? ''}:${field.key}`}
      id={inputId(field)}
      boardId={board.id}
      field={field}
      value={fields[field.key] ?? ''}
      attempts={attempts}
      choices={isMain(field) && (field.options?.length ?? 0) <= MAX_CHOICES}
      onChange={(next) => setFields((current) => ({ ...current, ...next }))}
    />
  )

  const boardField = (
    <div className="field-group">
      <label className="label" htmlFor="new-board">
        {t('new.board')}
      </label>
      <select
        id="new-board"
        className="input"
        value={board.id}
        onChange={(event) => {
          setBoardId(event.target.value)
          setType('')
          setFields({})
        }}
      >
        {list.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}
          </option>
        ))}
      </select>
    </div>
  )

  const typeField = (
    <div className="field-group">
      <label className="label" htmlFor="new-type">
        {t('new.type')}
      </label>
      <select
        id="new-type"
        className="input"
        value={chosenType?.key ?? ''}
        onChange={(event) => setType(event.target.value)}
      >
        <option value="">{t('new.choose')}</option>
        {board.settings.types.map((option) => (
          <option key={option.key} value={option.key}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )

  const priorityField = (
    <div className="field-group">
      <label className="label" htmlFor="new-priority">
        {t('new.priority')}
      </label>
      <select
        id="new-priority"
        className="input"
        value={priority}
        onChange={(event) => setPriority(event.target.value as (typeof PRIORITIES)[number])}
      >
        {PRIORITIES.map((option) => (
          <option key={option} value={option}>
            {t(`priority.${option}`)}
          </option>
        ))}
      </select>
    </div>
  )

  return (
    <>
      <Bar back={`/b/${encodeURIComponent(board.id)}`}>
        <div className="crumb">
          <b>{t('new.title')}</b>
        </div>
      </Bar>
      <form className="page form-page new-request" noValidate onSubmit={submit}>
        <div className="new-request-main">
          <h1 className="page-title wide-only">{t('new.title')}</h1>
          {compact ? (
            <div className="new-request-where">
              {boardField}
              {typeField}
            </div>
          ) : null}
          {board.restricted ? (
            <div className="restricted-note">
              <Icon name="lock" size={15} />
              <div>
                <b>{t('new.restricted', { board: board.name })}</b>
                {board.description ? <p>{board.description}</p> : null}
              </div>
            </div>
          ) : null}
          {asksTitle ? (
            <div className="field-group">
              <label className="label" htmlFor="new-title">
                {t('new.requestTitle')}
              </label>
              <input
                id="new-title"
                className="input"
                required
                maxLength={200}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
          ) : null}
          {mainFields.map(fieldControl)}
          {asksDescription ? (
            <div className="field-group">
              <label className="label" htmlFor="new-description">
                {t('new.description')}
              </label>
              <textarea
                id="new-description"
                className="textarea"
                rows={5}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                onPaste={pasteImages}
              />
            </div>
          ) : null}
          {asksDescription && config.imageUploads ? (
            <div className="field-group">
              <span className="label">{t('new.images')}</span>
              {images.length > 0 ? (
                <div className="image-picks">
                  {images.map((image) => (
                    <div className="image-pick" key={image.preview}>
                      <img src={image.preview} alt={image.file.name} />
                      <button
                        type="button"
                        className="button tiny"
                        aria-label={t('new.removeImage', { name: image.file.name })}
                        onClick={() => removeImage(image.preview)}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {images.length < MAX_IMAGES ? (
                <label className="button small image-add">
                  <Icon name="image" size={14} />
                  {t('new.addImages')}
                  <input
                    type="file"
                    accept={IMAGE_TYPES.join(',')}
                    multiple
                    onChange={(event) => {
                      addImages(Array.from(event.target.files ?? []))
                      event.target.value = ''
                    }}
                  />
                </label>
              ) : null}
              <p className={rejected ? 'form-hint warn' : 'form-hint'}>
                {rejected
                  ? t('new.imagesRejected', { max: MAX_IMAGES })
                  : t('new.imagesHint', { max: MAX_IMAGES })}
              </p>
            </div>
          ) : null}
          {compact ? (
            <section className="new-request-more" aria-label={t('new.details')}>
              {priorityField}
              {sideFields.map(fieldControl)}
            </section>
          ) : null}
          {chosenType?.note ? <p className="form-note">{chosenType.note}</p> : null}
          {issues.length > 0 ? (
            <div className="error" role="alert">
              {issues.map((issue) => (
                <div key={issue}>{issue}</div>
              ))}
            </div>
          ) : null}
          <div className="form-submit">
            <button type="submit" className="button primary" disabled={busy || (asksTitle && !title.trim())}>
              <Icon name="plus" size={15} />
              {t('new.create')}
            </button>
          </div>
        </div>
        {compact ? null : (
          <aside className="new-request-side" aria-label={t('new.details')}>
            {boardField}
            {typeField}
            {priorityField}
            {sideFields.map(fieldControl)}
          </aside>
        )}
      </form>
    </>
  )
}

function FieldControl({
  id,
  boardId,
  field,
  value,
  attempts,
  choices,
  onChange,
}: {
  id: string
  boardId: string
  field: Field
  value: string
  attempts: number
  choices: boolean
  onChange: (values: Record<string, string>) => void
}) {
  const { t } = useI18n()
  const { people } = useAppData()
  const [attemptsBefore] = useState(attempts)
  const set = (next: string) => onChange({ [field.key]: next })
  if (field.kind === 'list') {
    return <ListEditor id={id} field={field} value={value} attempts={attempts} onChange={set} />
  }
  const missing = attempts > attemptsBefore && Boolean(field.required) && !value
  const errorId = `${id}-error`
  const error = missing ? <FieldError id={errorId} text={t('field.required')} /> : null
  const label = `${field.label}${field.required ? ' *' : ''}`
  if (field.kind === 'select' && choices) {
    return (
      <fieldset className="field-group" aria-describedby={missing ? errorId : undefined}>
        <legend className="label">{label}</legend>
        <div className="board-options">
          {(field.options ?? []).map((option, index) => (
            <label key={option.value} className={`board-option ${value === option.value ? 'on' : ''}`}>
              <input
                id={index === 0 ? id : undefined}
                type="radio"
                name={id}
                required={field.required}
                checked={value === option.value}
                onChange={() => set(option.value)}
              />
              <span className="radio" aria-hidden="true" />
              {option.label}
            </label>
          ))}
        </div>
        {error}
      </fieldset>
    )
  }
  const shared = {
    id,
    className: 'input',
    required: field.required,
    value,
    'aria-invalid': missing ? true : undefined,
    'aria-describedby': missing ? errorId : undefined,
  }
  const options =
    field.kind === 'select'
      ? (field.options ?? [])
      : people.map((person) => ({ value: person.id, label: person.name }))
  return (
    <div className="field-group">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {field.kind === 'select' || field.kind === 'person' ? (
        <select {...shared} onChange={(event) => set(event.target.value)}>
          <option value="">{t('new.choose')}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.kind === 'record' ? (
        <RecordInput id={id} boardId={boardId} field={field} value={value} onChange={onChange} />
      ) : (
        <input
          {...shared}
          type={field.kind === 'date' ? 'date' : 'text'}
          onChange={(event) => set(event.target.value)}
        />
      )}
      {error}
    </div>
  )
}
