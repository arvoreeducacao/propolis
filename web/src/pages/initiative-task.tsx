import { useEffect, useState } from 'react'
import { api, type TaskDetail, type TaskEvent } from '../api.js'
import { Bar } from '../components/bar.js'
import { Icon } from '../components/icons.js'
import { PropertyRow, PropertySelect, PropertyText, TypeDot } from '../components/property.js'
import { Avatar, Empty, RequestSkeleton, StageGlyph } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, dateTime, isHttpUrl } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { longDate, mondayOf, weeksBetween } from '../weeks.js'
import { TASK_STATUS_LIST, TaskGlyph } from './initiatives.js'

const FIELD_LABEL: Record<string, MessageKey> = {
  title: 'task.title',
  status: 'task.status',
  ownerId: 'task.owner',
  week: 'task.week',
  streamId: 'task.stream',
  size: 'task.size',
  blockedReason: 'task.blockedReason',
  stretch: 'task.stretch',
  dependsOn: 'task.dependsOn',
  cautions: 'task.cautions',
}

function value(event: TaskEvent, key: string): string | undefined {
  const raw = event.data[key]
  if (raw === null || raw === undefined) return undefined
  return typeof raw === 'string' ? raw : String(raw)
}

export function InitiativeTaskPage({ initiativeId, number }: { initiativeId: string; number: string }) {
  const { t, locale } = useI18n()
  const { people, personById } = useAppData()
  const path = `/initiatives/${encodeURIComponent(initiativeId)}/tasks/${encodeURIComponent(number)}`
  const detail = useApi<TaskDetail>(path, 15000)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [comment, setComment] = useState('')
  const [newItem, setNewItem] = useState('')
  const [newLink, setNewLink] = useState('')
  const [newRequest, setNewRequest] = useState('')
  const [requestError, setRequestError] = useState(false)
  const [sending, setSending] = useState(false)

  const task = detail.data?.task
  useEffect(() => {
    if (task) {
      setTitle(task.title)
      setDescription(task.description)
    }
  }, [task?.title, task?.description, task])

  if (detail.error && !detail.data) {
    const missing = (detail.error as { status?: number }).status === 404
    return <Empty>{missing ? t('common.notFound') : t('common.error')}</Empty>
  }
  if (!detail.data || !task) return <RequestSkeleton />

  const { initiative, streams, events, requests } = detail.data
  const streamById = new Map(streams.map((stream) => [stream.id, stream]))
  const seen = new Map<string, number>()
  const checkKeys = task.checklist.map((item) => {
    const count = (seen.get(item.text) ?? 0) + 1
    seen.set(item.text, count)
    return `${item.text}#${count}`
  })
  const weeks = weeksBetween(initiative.startsOn, initiative.endsOn)
  if (task.week && !weeks.includes(task.week)) weeks.push(task.week)
  weeks.sort()

  const mutate = async (suffix: string, method: string, body?: unknown) => {
    await api(`${path}${suffix}`, { method, body })
    await detail.reload()
  }

  const sendComment = async () => {
    const text = comment.trim()
    if (!text || sending) return
    setSending(true)
    try {
      await mutate('/comments', 'POST', { text })
      setComment('')
    } finally {
      setSending(false)
    }
  }

  const linkRequest = async () => {
    const id = newRequest.trim()
    if (!id) return
    try {
      await mutate('/requests', 'POST', { requestId: id })
      setNewRequest('')
      setRequestError(false)
    } catch {
      setRequestError(true)
    }
  }

  const who = (event: TaskEvent) => {
    const person = personById(event.actorId)
    if (person) return person.name
    return event.origin === 'agent' ? t('tev.agent') : t('tev.someone')
  }

  const fieldValue = (field: string, raw: string | undefined): string => {
    if (raw === undefined || raw === '') return t('common.none')
    if (field === 'status') return t(`task.status.${raw}` as MessageKey)
    if (field === 'ownerId') return personById(raw)?.name ?? raw
    if (field === 'streamId') return streamById.get(raw)?.name ?? raw
    if (field === 'week') return longDate(raw, locale)
    if (field === 'stretch') return raw === 'true' ? t('common.yes') : t('common.no')
    return raw
  }

  const eventLine = (event: TaskEvent): string | undefined => {
    const name = who(event)
    const imported = value(event, 'text')
    if (event.origin === 'import' && imported && event.kind !== 'comment') return `${name}: ${imported}`
    switch (event.kind) {
      case 'created':
        return t('tev.created', { who: name })
      case 'edited':
        return t('tev.edited', { who: name })
      case 'changed': {
        const field = value(event, 'field') ?? ''
        return t('tev.changed', {
          who: name,
          field: FIELD_LABEL[field] ? t(FIELD_LABEL[field] as MessageKey).toLowerCase() : field,
          from: fieldValue(field, value(event, 'from')),
          to: fieldValue(field, value(event, 'to')),
        })
      }
      case 'pull_request':
        return t('tev.pullRequest', { who: name })
      case 'link_added':
        return t('tev.linkAdded', { who: name, title: value(event, 'title') ?? value(event, 'url') ?? '' })
      case 'request_linked':
        return t('tev.requestLinked', { who: name, id: value(event, 'requestId') ?? '' })
      case 'request_unlinked':
        return t('tev.requestUnlinked', { who: name, id: value(event, 'requestId') ?? '' })
      case 'checked':
        if (event.data.added) return t('tev.itemAdded', { who: name, text: value(event, 'text') ?? '' })
        return t(event.data.done ? 'tev.checked' : 'tev.unchecked', {
          who: name,
          text: value(event, 'text') ?? '',
        })
      default:
        return undefined
    }
  }

  return (
    <>
      <Bar back={`/initiatives/${encodeURIComponent(initiative.id)}`}>
        <div className="crumb">
          <Link to="/initiatives">{t('nav.initiatives')}</Link>
          <Icon name="caret-right" size={12} />
          <Link to={`/initiatives/${encodeURIComponent(initiative.id)}`}>{initiative.name}</Link>
          <Icon name="caret-right" size={12} />
          <b>{task.ref}</b>
        </div>
        <span className="spacer" />
        {task.status === 'done' ? (
          <button
            type="button"
            className="button small"
            onClick={() => mutate('', 'PATCH', { status: 'todo' })}
          >
            {t('task.reopen')}
          </button>
        ) : (
          <button
            type="button"
            className="button small"
            onClick={() => mutate('', 'PATCH', { status: 'done' })}
          >
            <Icon name="check" size={15} />
            {t('task.markDone')}
          </button>
        )}
      </Bar>
      <div className="request-body">
        <div className="doc">
          <div>
            <input
              className="title-input"
              aria-label={t('task.title')}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => {
                const next = title.trim()
                if (next && next !== task.title) void mutate('', 'PATCH', { title: next })
                else setTitle(task.title)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
            <nav className="trail" aria-label={t('task.trail')}>
              <Icon name="calendar" size={13} />
              {initiative.name}
              {task.streamId && streamById.get(task.streamId) ? (
                <>
                  <Icon name="arrow-right" size={12} />
                  <b>{streamById.get(task.streamId)?.name}</b>
                </>
              ) : null}
            </nav>
          </div>

          <section className="task-section">
            <label className="label" htmlFor="task-description">
              {t('task.description')}
            </label>
            <textarea
              id="task-description"
              className="textarea task-description"
              rows={Math.min(14, Math.max(4, description.split('\n').length + 1))}
              placeholder={t('task.descriptionPlaceholder')}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              onBlur={() => {
                if (description !== task.description) void mutate('', 'PATCH', { description })
              }}
            />
          </section>

          {task.dependsOn || task.cautions ? (
            <section className="task-section task-notes">
              {task.dependsOn ? (
                <div className="box">
                  <div className="label">{t('task.dependsOn')}</div>
                  <p>{task.dependsOn}</p>
                </div>
              ) : null}
              {task.cautions ? (
                <div className="box">
                  <div className="label">{t('task.cautions')}</div>
                  <p>{task.cautions}</p>
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="task-section">
            <div className="label">{t('task.checklist')}</div>
            <div className="list">
              {task.checklist.map((item, index) => (
                <div className="row plain check-item" key={checkKeys[index]}>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={(event) =>
                        mutate(`/checklist/${index}`, 'PATCH', { done: event.target.checked })
                      }
                    />
                    <span className={item.done ? 'done-text' : ''}>{item.text}</span>
                  </label>
                  <button
                    type="button"
                    className="icon-button tiny"
                    aria-label={t('common.remove')}
                    onClick={() => mutate(`/checklist/${index}`, 'DELETE')}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              ))}
              <div className="row plain stream-row">
                <Icon name="plus" size={14} />
                <input
                  className="prop-input"
                  placeholder={t('task.addItem')}
                  aria-label={t('task.addItem')}
                  value={newItem}
                  onChange={(event) => setNewItem(event.target.value)}
                  onKeyDown={async (event) => {
                    if (event.key === 'Enter' && newItem.trim()) {
                      await mutate('/checklist', 'POST', { text: newItem.trim() })
                      setNewItem('')
                    }
                  }}
                />
              </div>
            </div>
          </section>

          <section className="task-section">
            <div className="label">{t('task.links')}</div>
            <div className="list">
              {task.links.map((link, index) => (
                <div className="row plain stream-row" key={link.url}>
                  <Icon name="link" size={14} />
                  {isHttpUrl(link.url) ? (
                    <a className="row-title link-title" href={link.url} target="_blank" rel="noreferrer">
                      {link.title}
                    </a>
                  ) : (
                    <span className="row-title link-title">{link.title}</span>
                  )}
                  <button
                    type="button"
                    className="icon-button tiny"
                    aria-label={t('common.remove')}
                    onClick={() => mutate(`/links/${index}`, 'DELETE')}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              ))}
              <div className="row plain stream-row">
                <Icon name="plus" size={14} />
                <input
                  className="prop-input"
                  placeholder={t('task.addLink')}
                  aria-label={t('task.addLink')}
                  value={newLink}
                  onChange={(event) => setNewLink(event.target.value)}
                  onKeyDown={async (event) => {
                    if (event.key === 'Enter' && newLink.trim()) {
                      await mutate('/links', 'POST', { url: newLink.trim() })
                      setNewLink('')
                    }
                  }}
                />
              </div>
            </div>
          </section>

          <section className="task-section">
            <div className="label">{t('task.requests')}</div>
            <div className="list">
              {requests.map((request) => (
                <div className="row plain stream-row" key={request.id}>
                  {request.stage ? <StageGlyph stage={request.stage} /> : <Icon name="hexagon" size={14} />}
                  {request.missing ? (
                    <span className="row-title link-title">{request.id}</span>
                  ) : (
                    <Link className="row-title link-title" to={`/r/${encodeURIComponent(request.id)}`}>
                      <span className="code">{request.id}</span> {request.title}
                    </Link>
                  )}
                  <button
                    type="button"
                    className="icon-button tiny"
                    aria-label={t('common.remove')}
                    onClick={() => mutate(`/requests/${encodeURIComponent(request.id)}`, 'DELETE')}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              ))}
              <div className="row plain stream-row">
                <Icon name="plus" size={14} />
                <input
                  className="prop-input"
                  placeholder={t('task.addRequest')}
                  aria-label={t('task.addRequest')}
                  aria-invalid={requestError}
                  value={newRequest}
                  onChange={(event) => {
                    setNewRequest(event.target.value)
                    setRequestError(false)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void linkRequest()
                  }}
                />
              </div>
            </div>
            {requestError ? (
              <p className="form-error" role="alert">
                {t('task.requestNotFound')}
              </p>
            ) : null}
          </section>

          <div className="activity-head">{t('task.history')}</div>
          <div className="feed">
            {events.map((event) => {
              if (event.kind === 'comment') {
                const person = personById(event.actorId)
                return (
                  <div className="msg team" key={event.id}>
                    <Avatar person={person ?? { name: who(event) }} size="lg" />
                    <div>
                      <div className="who">
                        {who(event)}
                        <span className="where">{dateTime(event.at, locale)}</span>
                      </div>
                      <div className="msg-text">{value(event, 'text') ?? ''}</div>
                    </div>
                  </div>
                )
              }
              const line = eventLine(event)
              if (!line) return null
              return (
                <div className="event" key={event.id}>
                  {line}
                  <span className="muted"> · {ago(event.at)}</span>
                </div>
              )
            })}
          </div>
          <div className="composer">
            <textarea
              aria-label={t('task.comment')}
              placeholder={t('task.comment')}
              rows={3}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  void sendComment()
                }
              }}
            />
            <div className="composer-foot">
              <span className="spacer" />
              <button
                type="button"
                className="button small primary"
                disabled={!comment.trim() || sending}
                onClick={sendComment}
              >
                {t('task.send')}
              </button>
            </div>
          </div>
        </div>

        <aside className="side" aria-label={t('side.details')}>
          <div className="side-group props">
            <PropertySelect
              label={t('task.status')}
              value={task.status}
              options={TASK_STATUS_LIST.map((status) => ({
                key: status,
                text: t(`task.status.${status}` as MessageKey),
                glyph: <TaskGlyph status={status} />,
              }))}
              onChange={(status) => mutate('', 'PATCH', { status })}
            />
            <PropertySelect
              label={t('task.owner')}
              value={task.ownerId}
              placeholder={t('init.noOwner')}
              clearText={t('init.noOwner')}
              options={people.map((person) => ({
                key: person.id,
                text: person.name,
                glyph: <Avatar person={person} size="sm" />,
              }))}
              onChange={(ownerId) => mutate('', 'PATCH', { ownerId: ownerId || null })}
            />
            <PropertySelect
              label={t('task.week')}
              value={task.week}
              placeholder={t('init.noWeek')}
              clearText={t('init.noWeek')}
              options={weeks.map((week) => ({
                key: week,
                text: longDate(week, locale),
                glyph: <Icon name="calendar" size={14} />,
              }))}
              onChange={(week) => mutate('', 'PATCH', { week: week ? mondayOf(week) : null })}
            />
            <PropertySelect
              label={t('task.stream')}
              value={task.streamId}
              placeholder={t('init.noStream')}
              clearText={t('init.noStream')}
              options={streams.map((stream) => ({
                key: stream.id,
                text: stream.name,
                glyph: <TypeDot color={stream.color} />,
              }))}
              onChange={(streamId) => mutate('', 'PATCH', { streamId: streamId || null })}
            />
            <PropertyText
              label={t('task.size')}
              value={task.size ?? ''}
              placeholder={t('prop.empty')}
              onSave={(size) => mutate('', 'PATCH', { size: size || null })}
            />
            {task.status === 'blocked' || task.blockedReason ? (
              <PropertyText
                label={t('task.blockedReason')}
                value={task.blockedReason ?? ''}
                placeholder={t('prop.empty')}
                onSave={(blockedReason) => mutate('', 'PATCH', { blockedReason: blockedReason || null })}
              />
            ) : null}
            <PropertyText
              label={t('task.pullRequest')}
              value={task.pullRequestUrl ?? ''}
              placeholder={t('prop.empty')}
              onSave={(pullRequestUrl) => mutate('', 'PATCH', { pullRequestUrl: pullRequestUrl || null })}
            />
            {task.pullRequestUrl && isHttpUrl(task.pullRequestUrl) ? (
              <PropertyRow label="">
                <a
                  className="prop-static link-title"
                  href={task.pullRequestUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="pr" size={14} />
                  <span className="option-name">{t('task.openPullRequest')}</span>
                </a>
              </PropertyRow>
            ) : null}
          </div>
          <hr />
          <div className="side-group props">
            <PropertyRow label={t('task.created')}>
              <div className="prop-static">
                <span className="option-name">{dateTime(task.createdAt, locale)}</span>
              </div>
            </PropertyRow>
            <PropertyRow label={t('task.updated')}>
              <div className="prop-static">
                <span className="option-name">{dateTime(task.updatedAt, locale)}</span>
              </div>
            </PropertyRow>
          </div>
        </aside>
      </div>
    </>
  )
}
