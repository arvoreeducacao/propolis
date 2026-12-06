import { type FormEvent, useState } from 'react'
import { ApiError, api, type Request } from '../api.js'
import { Icon } from '../components/icons.js'
import { FormSkeleton } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useI18n } from '../i18n.js'
import { useRouter } from '../router.js'

const PRIORITIES = ['high', 'medium', 'low'] as const

export function NewRequestPage({ boardId: fixedBoard }: { boardId?: string } = {}) {
  const { t } = useI18n()
  const { boards, people, reloadBoards } = useAppData()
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

  const list = boards?.boards ?? []
  const board = list.find((candidate) => candidate.id === boardId) ?? list[0]
  if (!board) return <FormSkeleton />

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setIssues([])
    try {
      const created = await api<Request>('/requests', {
        method: 'POST',
        body: {
          boardId: board.id,
          title: title.trim(),
          description: description.trim() || undefined,
          type: type || undefined,
          priority,
          fields: Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== '')),
        },
      })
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
      <form className="page form-page" onSubmit={submit}>
        <h1 className="page-title">{t('new.title')}</h1>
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
          />
        </div>
        <div className="two-cols">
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
              ) : (
                <input
                  id={id}
                  className="input"
                  required={field.required}
                  value={value}
                  onChange={(event) => set(event.target.value)}
                />
              )}
            </div>
          )
        })}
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
      </form>
    </>
  )
}
