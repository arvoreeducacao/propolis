import { type ClipboardEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { ApiError, api, type Request } from '../api.js'
import { Icon } from '../components/icons.js'
import { RecordInput } from '../components/record-picker.js'
import { FormSkeleton } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useI18n } from '../i18n.js'
import { useRouter } from '../router.js'

const PRIORITIES = ['high', 'medium', 'low'] as const
const MAX_IMAGES = 5
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

interface PickedImage {
  file: File
  preview: string
}

export function NewRequestPage({ boardId: fixedBoard }: { boardId?: string } = {}) {
  const { t } = useI18n()
  const { boards, people, reloadBoards, config } = useAppData()
  const { navigate, search } = useRouter()
  const requested = fixedBoard ?? search.get('board')
  const [boardId, setBoardId] = useState(requested ?? '')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState('')
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>('medium')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [issues, setIssues] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [images, setImages] = useState<PickedImage[]>([])
  const [rejected, setRejected] = useState(false)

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

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setIssues([])
    try {
      const payload = {
        boardId: board.id,
        title: title.trim(),
        description: description.trim() || undefined,
        type: type || undefined,
        priority,
        fields: Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== '')),
      }
      let body: unknown = payload
      if (images.length > 0) {
        const form = new FormData()
        form.set('request', JSON.stringify(payload))
        for (const image of images) form.append('images', image.file, image.file.name)
        body = form
      }
      const created = await api<Request>('/requests', { method: 'POST', body })
      await reloadBoards()
      navigate(`/r/${encodeURIComponent(created.id)}`)
    } catch (error) {
      setIssues(error instanceof ApiError && error.issues.length > 0 ? error.issues : [t('new.error')])
      setBusy(false)
    }
  }

  return (
    <>
      <div className="bar">
        <div className="crumb">
          <b>{t('new.title')}</b>
        </div>
      </div>
      <form className="page form-page new-request" onSubmit={submit}>
        <div className="new-request-main">
          <h1 className="page-title">{t('new.title')}</h1>
          {board.restricted ? (
            <div className="restricted-note">
              <Icon name="lock" size={15} />
              <div>
                <b>{t('new.restricted', { board: board.name })}</b>
                {board.description ? <p>{board.description}</p> : null}
              </div>
            </div>
          ) : null}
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
          {config.imageUploads ? (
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
          {issues.length > 0 ? (
            <div className="error" role="alert">
              {issues.map((issue) => (
                <div key={issue}>{issue}</div>
              ))}
            </div>
          ) : null}
          <div>
            <button type="submit" className="button primary" disabled={busy || !title.trim()}>
              <Icon name="plus" size={15} />
              {t('new.create')}
            </button>
          </div>
        </div>
        <aside className="new-request-side" aria-label={t('new.details')}>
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
          <div className="field-group">
            <label className="label" htmlFor="new-type">
              {t('new.type')}
            </label>
            <select
              id="new-type"
              className="input"
              value={type}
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
          {board.settings.fields.map((field) => {
            const id = `new-field-${field.key}`
            const value = fields[field.key] ?? ''
            const set = (next: string) => setFields({ ...fields, [field.key]: next })
            const options =
              field.kind === 'select'
                ? (field.options ?? [])
                : people.map((person) => ({ value: person.id, label: person.name }))
            return (
              <div className="field-group" key={field.key}>
                <label className="label" htmlFor={id}>
                  {field.label}
                  {field.required ? ' *' : ''}
                </label>
                {field.kind === 'select' || field.kind === 'person' ? (
                  <select
                    id={id}
                    className="input"
                    required={field.required}
                    value={value}
                    onChange={(event) => set(event.target.value)}
                  >
                    <option value="">{t('new.choose')}</option>
                    {options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : field.kind === 'record' ? (
                  <RecordInput
                    id={id}
                    boardId={board.id}
                    field={field}
                    value={value}
                    onChange={(next) => setFields({ ...fields, ...next })}
                  />
                ) : (
                  <input
                    id={id}
                    type={field.kind === 'date' ? 'date' : 'text'}
                    className="input"
                    required={field.required}
                    value={value}
                    onChange={(event) => set(event.target.value)}
                  />
                )}
              </div>
            )
          })}
        </aside>
      </form>
    </>
  )
}
