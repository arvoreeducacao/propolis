import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError, api, type KnowledgeDocument, type KnowledgeSummary } from '../api.js'
import { Icon } from '../components/icons.js'
import { Empty, EmptyState, PageState, SettingsSkeleton } from '../components/ui.js'
import { useAppData } from '../data.js'
import { dateTime } from '../format.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'

const NEW_DOCUMENT = 'new'

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function knowledgePath(boardId: string, documentId?: string): string {
  const base = `/b/${encodeURIComponent(boardId)}/knowledge`
  return documentId ? `${base}/${encodeURIComponent(documentId)}` : base
}

function EditedLine({ updatedBy, updatedAt }: { updatedBy?: string; updatedAt: string }) {
  const { t, locale } = useI18n()
  const { personById } = useAppData()
  const who = personById(updatedBy)?.name
  const date = dateTime(updatedAt, locale)
  return <>{who ? t('knowledge.editedBy', { who, date }) : t('knowledge.edited', { date })}</>
}

export function KnowledgePage({ boardId }: { boardId: string }) {
  const { t } = useI18n()
  const { boards } = useAppData()
  const board = boards?.boards.find((candidate) => candidate.id === boardId)
  const documents = useApi<KnowledgeSummary[]>(`/boards/${encodeURIComponent(boardId)}/knowledge`)
  const [query, setQuery] = useState('')

  if (boards && !board) return <Empty>{t('board.notFound')}</Empty>

  const needle = normalize(query)
  const all = documents.data ?? []
  const visible = needle
    ? all.filter((document) => normalize(`${document.title} ${document.summary}`).includes(needle))
    : all

  return (
    <>
      <div className="bar">
        <div className="crumb">
          <Link to={`/b/${encodeURIComponent(boardId)}`}>{board?.name ?? boardId}</Link>
          <Icon name="caret-right" size={12} />
          <b>{t('board.knowledge')}</b>
        </div>
        <span className="spacer" />
        {all.length > 0 ? (
          <label className="search">
            <Icon name="search" size={15} />
            <input
              type="search"
              placeholder={t('knowledge.search')}
              aria-label={t('knowledge.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        ) : null}
        <Link to={knowledgePath(boardId, NEW_DOCUMENT)} className="button small primary">
          <Icon name="plus" size={14} />
          {t('knowledge.new')}
        </Link>
      </div>
      <div className="page knowledge-page">
        <h1 className="page-title">{t('board.knowledge')}</h1>
        <p className="knowledge-lede">{t('knowledge.lede')}</p>
        {documents.data === undefined ? (
          <PageState loading={documents.loading} error={documents.error} />
        ) : all.length === 0 ? (
          <EmptyState
            icon="book"
            title={t('knowledge.emptyTitle')}
            actions={
              <Link to={knowledgePath(boardId, NEW_DOCUMENT)} className="button small primary">
                <Icon name="plus" size={14} />
                {t('knowledge.new')}
              </Link>
            }
          >
            {t('knowledge.emptyText')}
          </EmptyState>
        ) : visible.length === 0 ? (
          <p className="empty">{t('knowledge.noMatch')}</p>
        ) : (
          <div className="list">
            {visible.map((document) => (
              <Link key={document.id} to={knowledgePath(boardId, document.id)} className="row knowledge-row">
                <span className="row-icon">
                  <Icon name="file" size={15} />
                </span>
                <div>
                  <div className="row-title">{document.title}</div>
                  {document.summary ? (
                    <div className="row-sub knowledge-summary">{document.summary}</div>
                  ) : null}
                </div>
                <span className="knowledge-meta">
                  <EditedLine updatedBy={document.updatedBy} updatedAt={document.updatedAt} />
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

function LineInput({
  className,
  label,
  placeholder,
  maxLength,
  value,
  onChange,
}: {
  className: string
  label: string
  placeholder: string
  maxLength: number
  value: string
  onChange: (value: string) => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || value === undefined) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [value])

  return (
    <textarea
      ref={ref}
      rows={1}
      className={className}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      value={value}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.preventDefault()
      }}
      onChange={(event) => onChange(event.target.value.replace(/\s*\n+\s*/g, ' '))}
    />
  )
}

interface Draft {
  title: string
  summary: string
  body: string
}

const EMPTY_DRAFT: Draft = { title: '', summary: '', body: '' }

function toDraft(document: KnowledgeDocument): Draft {
  return { title: document.title, summary: document.summary, body: document.body }
}

export function KnowledgeDocumentPage({ boardId, documentId }: { boardId: string; documentId: string }) {
  const { t } = useI18n()
  const { boards } = useAppData()
  const { navigate } = useRouter()
  const board = boards?.boards.find((candidate) => candidate.id === boardId)
  const isNew = documentId === NEW_DOCUMENT
  const loaded = useApi<KnowledgeDocument>(isNew ? null : `/knowledge/${encodeURIComponent(documentId)}`)
  const [saved, setSaved] = useState<KnowledgeDocument | undefined>(undefined)
  const [draft, setDraft] = useState<Draft | undefined>(isNew ? EMPTY_DRAFT : undefined)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [issues, setIssues] = useState<string[]>([])

  useEffect(() => {
    if (loaded.data && !saved) {
      setSaved(loaded.data)
      setDraft(toDraft(loaded.data))
    }
  }, [loaded.data, saved])

  if (boards && !board) return <Empty>{t('board.notFound')}</Empty>
  if (loaded.error) {
    const missing = loaded.error instanceof ApiError && loaded.error.status === 404
    return <Empty>{missing ? t('knowledge.notFound') : t('common.error')}</Empty>
  }
  if (!draft) return <SettingsSkeleton />

  const baseline = saved ? toDraft(saved) : EMPTY_DRAFT
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const canSave = dirty && !saving && draft.title.trim() !== '' && draft.body.trim() !== ''
  const patch = (next: Partial<Draft>) => {
    setJustSaved(false)
    setDraft({ ...draft, ...next })
  }

  const save = async () => {
    setSaving(true)
    setIssues([])
    const body = { title: draft.title.trim(), summary: draft.summary.trim(), body: draft.body }
    try {
      const document = saved
        ? await api<KnowledgeDocument>(`/knowledge/${encodeURIComponent(saved.id)}`, { method: 'PUT', body })
        : await api<KnowledgeDocument>(`/boards/${encodeURIComponent(boardId)}/knowledge`, {
            method: 'POST',
            body,
          })
      setSaved(document)
      setDraft(toDraft(document))
      setJustSaved(true)
      if (!saved) navigate(knowledgePath(boardId, document.id), { replace: true })
    } catch (error) {
      setIssues(error instanceof ApiError && error.issues.length > 0 ? error.issues : [t('knowledge.error')])
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!saved) return
    setDeleting(true)
    setIssues([])
    try {
      await api(`/knowledge/${encodeURIComponent(saved.id)}`, { method: 'DELETE' })
      navigate(knowledgePath(boardId))
    } catch {
      setIssues([t('knowledge.deleteError')])
      setDeleting(false)
      setConfirming(false)
    }
  }

  return (
    <>
      <div className="bar">
        <div className="crumb knowledge-crumb">
          <Link to={`/b/${encodeURIComponent(boardId)}`}>{board?.name ?? boardId}</Link>
          <Icon name="caret-right" size={12} />
          <Link to={knowledgePath(boardId)}>{t('board.knowledge')}</Link>
          <Icon name="caret-right" size={12} />
          <b>{saved?.title || t('knowledge.untitled')}</b>
        </div>
        <span className="spacer" />
        {justSaved && !dirty ? (
          <span className="muted" role="status">
            {t('settings.saved')}
          </span>
        ) : null}
        {saved ? (
          confirming ? (
            <>
              <button type="button" className="text-danger" disabled={deleting} onClick={remove}>
                <Icon name="trash" size={14} />
                {t('knowledge.confirmDelete')}
              </button>
              <button type="button" className="button small" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <button type="button" className="text-danger" onClick={() => setConfirming(true)}>
              <Icon name="trash" size={14} />
              {t('knowledge.delete')}
            </button>
          )
        ) : null}
        <button type="button" className="button small" onClick={() => navigate(knowledgePath(boardId))}>
          {dirty ? t('settings.discard') : t('knowledge.back')}
        </button>
        <button type="button" className="button small primary" disabled={!canSave} onClick={save}>
          {saving ? t('settings.saving') : t('settings.save')}
        </button>
      </div>
      <div className="page knowledge-page">
        <LineInput
          className="title-input knowledge-line"
          label={t('knowledge.title')}
          placeholder={t('knowledge.titlePlaceholder')}
          maxLength={200}
          value={draft.title}
          onChange={(title) => patch({ title })}
        />
        {saved ? (
          <p className="knowledge-edited">
            <EditedLine updatedBy={saved.updatedBy} updatedAt={saved.updatedAt} />
          </p>
        ) : null}
        <LineInput
          className="lede-input knowledge-line"
          label={t('knowledge.summary')}
          placeholder={t('knowledge.summaryPlaceholder')}
          maxLength={500}
          value={draft.summary}
          onChange={(summary) => patch({ summary })}
        />
        {issues.length > 0 ? (
          <div className="error knowledge-issues" role="alert">
            {issues.map((issue) => (
              <div key={issue}>{issue}</div>
            ))}
          </div>
        ) : null}
        <textarea
          className="textarea knowledge-body"
          aria-label={t('knowledge.body')}
          placeholder={t('knowledge.bodyPlaceholder')}
          maxLength={100000}
          value={draft.body}
          onChange={(event) => patch({ body: event.target.value })}
        />
      </div>
    </>
  )
}
