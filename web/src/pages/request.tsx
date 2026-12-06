import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { type Activity, api, type Board, type PublicPerson, type RequestDetail } from '../api.js'
import { Icon } from '../components/icons.js'
import { agentPicture, isBotPerson } from '../agent.js'
import { AgentAvatar, AgentTag, Avatar, Empty, RequestSkeleton, StageGlyph } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, clock, dateTime, STAGES, type StageName, slackLink } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { MoveSheet } from './move-sheet.js'

const PRIORITIES = ['high', 'medium', 'low'] as const
const RESOLUTIONS = ['resolved', 'canceled', 'duplicate', 'unanswered'] as const

function text(activity: Activity, key: string): string | undefined {
  const value = activity.data[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function Mentions({ value, people }: { value: string; people: PublicPerson[] }) {
  const parts = value.split(/(<@[A-Z0-9]+>|@[\p{L}][\p{L}\p{N}._-]*)/gu)
  return (
    <>
      {parts.map((part, index) => {
        const key = `${index}:${part}`
        const slackMention = part.match(/^<@([A-Z0-9]+)>$/)
        if (slackMention) {
          const person = people.find((candidate) => candidate.slackUserId === slackMention[1])
          return (
            <span className="mention" key={key}>
              @{person?.name ?? slackMention[1]}
            </span>
          )
        }
        if (part.startsWith('@')) {
          return (
            <span className="mention" key={key}>
              {part}
            </span>
          )
        }
        return <Fragment key={key}>{part}</Fragment>
      })}
    </>
  )
}

export function RequestPage({ requestId }: { requestId: string }) {
  const { t, plural, locale } = useI18n()
  const { boards, people, personById, reloadBoards } = useAppData()
  const detail = useApi<RequestDetail>(`/requests/${encodeURIComponent(requestId)}`, 15000)
  const [moving, setMoving] = useState(false)
  const [target, setTarget] = useState<'slack' | 'internal'>('slack')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [title, setTitle] = useState('')
  const [handoffOpen, setHandoffOpen] = useState(true)
  const [copied, setCopied] = useState(false)

  const request = detail.data?.request
  useEffect(() => {
    if (request) setTitle(request.title)
  }, [request?.title, request])

  if (detail.error && !detail.data) {
    const missing = (detail.error as { status?: number }).status === 404
    return <Empty>{missing ? t('common.notFound') : t('common.error')}</Empty>
  }
  if (!detail.data || !request) return <RequestSkeleton />

  const { activities, board, movedFrom } = detail.data
  const done = request.stage === 'done'
  const base = `/requests/${encodeURIComponent(request.id)}`

  const refresh = async () => {
    await Promise.all([detail.reload(), reloadBoards()])
  }

  const mutate = async (path: string, method: string, body: unknown) => {
    await api(`${base}${path}`, { method, body })
    await refresh()
  }

  const requester = personById(request.requesterId)
  const owner = personById(request.ownerId)
  const agentName = board?.settings.agent?.name || t('agent.tag')
  const picture = agentPicture(board)
  const hasThread = Boolean(request.slack)
  const handoff = [...activities].reverse().find((activity) => activity.kind === 'handoff')
  const messages = activities.filter((activity) => activity.kind === 'message')
  const movedTo = activities
    .filter((activity) => activity.kind === 'moved' && text(activity, 'to'))
    .map((activity) => text(activity, 'to') as string)
  const pullRequest = [...activities]
    .reverse()
    .find((activity) => activity.kind === 'pull_request' && text(activity, 'url'))

  const send = async () => {
    const value = draft.trim()
    if (!value || sending) return
    setSending(true)
    try {
      await mutate('/messages', 'POST', { text: value, internal: target === 'internal' })
      setDraft('')
    } finally {
      setSending(false)
    }
  }

  const discard = async () => {
    if (window.confirm(t('req.discardConfirm')))
      await mutate('/stage', 'POST', { stage: 'done', resolution: 'canceled' })
  }

  const copyPrompt = async (prompt: string) => {
    await navigator.clipboard.writeText(prompt)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const agentActor = (activity: Activity): { imageUrl?: string } | undefined => {
    const person = personById(activity.actorId)
    if (person && isBotPerson(board, person)) return { imageUrl: person.avatarUrl }
    if (activity.voice === 'agent' || (!person && activity.origin === 'agent')) return { imageUrl: picture }
    return undefined
  }

  const actorName = (activity: Activity): string => {
    const person = personById(activity.actorId)
    if (person) return person.name
    if (activity.voice === 'agent' || activity.origin === 'agent') return agentName
    const named = text(activity, 'authorName')
    if (named) return named
    return activity.origin === 'system' ? t('ev.system') : t('ev.someone')
  }

  const trailSource: MessageKey = request.movedFrom
    ? 'trail.board'
    : request.slack?.source === 'dm'
      ? 'trail.dm'
      : request.slack?.source === 'channel'
        ? 'trail.channel'
        : activities[0]?.origin === 'import'
          ? 'trail.import'
          : 'trail.board'
  const boardName = (boardId: string | undefined) =>
    boards?.boards.find((candidate) => candidate.id === boardId)?.name ?? ''
  const originLabel: MessageKey = request.movedFrom
    ? 'origin.moved'
    : request.slack?.source === 'dm'
      ? 'origin.dm'
      : request.slack?.source === 'channel'
        ? 'origin.channel'
        : activities[0]?.origin === 'api'
          ? 'origin.api'
          : activities[0]?.origin === 'import'
            ? 'origin.import'
            : 'origin.board'

  const renderEvent = (activity: Activity): ReactNode => {
    const actor = actorName(activity)
    switch (activity.kind) {
      case 'stage_changed': {
        const to = text(activity, 'to') as StageName | undefined
        if (to === 'done') {
          return t('ev.done', {
            actor,
            resolution: t(
              `resolution.${(text(activity, 'resolution') ?? 'resolved') as (typeof RESOLUTIONS)[number]}`,
            ).toLowerCase(),
          })
        }
        return to ? t('ev.stage', { actor, stage: t(`stage.${to}`) }) : null
      }
      case 'owner_changed': {
        const next = personById(text(activity, 'to'))
        return next ? t('ev.owner', { actor, owner: next.name }) : t('ev.unassigned', { actor })
      }
      case 'moved': {
        const to = text(activity, 'to')
        const from = text(activity, 'from')
        return to ? t('ev.movedTo', { id: to }) : from ? t('ev.movedFrom', { id: from }) : null
      }
      case 'created':
        return t('ev.created', { actor })
      case 'fields_changed':
        return t('ev.fields', { actor })
      case 'pull_request':
        return t('ev.pr')
      default:
        return null
    }
  }

  const marker = (activity: Activity): { icon: 'slack' | 'hexagon' | 'sparkle'; label: string } => {
    const time = clock(activity.at, locale)
    if (activity.origin === 'slack') return { icon: 'slack', label: t('marker.slack', { time }) }
    if (activity.origin === 'agent') return { icon: 'sparkle', label: t('marker.agent', { time }) }
    if (activity.origin === 'board') {
      return { icon: 'hexagon', label: t(hasThread ? 'marker.boardSlack' : 'marker.board', { time }) }
    }
    return { icon: 'hexagon', label: t(activity.origin === 'api' ? 'marker.api' : 'marker.other', { time }) }
  }

  return (
    <>
      <div className="bar">
        <div className="crumb">
          <Link to={`/b/${encodeURIComponent(request.boardId)}`}>{board?.name ?? request.boardId}</Link>
          <Icon name="caret-right" size={12} />
          <b>{request.id}</b>
        </div>
        <span className="tag live">
          <span className="status-dot" />
          {t('req.live')}
        </span>
        <span className="spacer" />
        {request.slack ? (
          <a
            className="button small"
            href={slackLink(request.slack.channel, request.slack.threadTs)}
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="slack" size={15} />
            {t('req.openInSlack')}
          </a>
        ) : null}
        <button type="button" className="button small" onClick={() => setMoving(true)}>
          <Icon name="bend-up-right" size={15} />
          {t('req.move')}
        </button>
        {done ? (
          <button
            type="button"
            className="button small"
            onClick={() => mutate('/stage', 'POST', { stage: 'new' })}
          >
            {t('req.reopen')}
          </button>
        ) : (
          <button type="button" className="button small" onClick={discard}>
            {t('req.discard')}
          </button>
        )}
      </div>
      <div className="request-body">
        <div className="doc">
          <div>
            <input
              className="title-input"
              aria-label={t('req.titleEdit')}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => {
                const next = title.trim()
                if (next && next !== request.title) void mutate('', 'PATCH', { title: next })
                else setTitle(request.title)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
            <nav className="trail" aria-label={t('req.trail')}>
              <Icon name={request.slack ? 'slack' : 'file'} size={13} />
              {t(trailSource)}
              {movedFrom ? (
                <>
                  <Icon name="arrow-right" size={12} />
                  <Link to={`/r/${encodeURIComponent(movedFrom.id)}`}>
                    <b>{movedFrom.id}</b>
                  </Link>{' '}
                  {boardName(movedFrom.boardId)}
                </>
              ) : null}
              <Icon name="arrow-right" size={12} />
              <b>{request.id}</b> {board?.name}
            </nav>
          </div>

          {handoff ? (
            <section className="handoff" aria-label={t('handoff.label')}>
              <div className="handoff-head">
                <div>
                  <div className="label">{t('handoff.label')}</div>
                  <div className="handoff-title">{t('handoff.title')}</div>
                </div>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setHandoffOpen(!handoffOpen)}
                  aria-expanded={handoffOpen}
                >
                  {handoffOpen ? t('handoff.minimize') : t('handoff.expand')}
                  <Icon name={handoffOpen ? 'caret-up' : 'caret-down'} size={12} />
                </button>
              </div>
              {handoffOpen ? (
                <>
                  {text(handoff, 'diagnosis') ? (
                    <div className="box">
                      <div className="label">{t('handoff.checked')}</div>
                      <p>{text(handoff, 'diagnosis')}</p>
                    </div>
                  ) : null}
                  {text(handoff, 'title') ? (
                    <div className="box">
                      <div className="label">{t('handoff.needs')}</div>
                      <p>{text(handoff, 'title')}</p>
                    </div>
                  ) : null}
                  {text(handoff, 'prompt') ? (
                    <div className="fold">
                      <Icon name="terminal" size={14} />
                      {t('handoff.prompt')}
                      <button
                        type="button"
                        className="button small"
                        onClick={() => copyPrompt(text(handoff, 'prompt') as string)}
                      >
                        <Icon name={copied ? 'check' : 'clipboard'} size={15} />
                        {copied ? t('common.copied') : t('handoff.copy')}
                      </button>
                    </div>
                  ) : null}
                  {!done ? (
                    <div className="handoff-actions">
                      <button
                        type="button"
                        className="button small"
                        onClick={() => mutate('/stage', 'POST', { stage: 'done', resolution: 'resolved' })}
                      >
                        <Icon name="check" size={15} />
                        {t('handoff.complete')}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}

          <div className="activity-head">
            {t('activity.title')}
            <span className="muted">{plural('activity.count', messages.length)}</span>
            <span className="legend">
              <span>
                <Icon name="slack" size={12} />
                {t('legend.slack')}
              </span>
              <span>
                <Icon name="hexagon" size={12} />
                {t('legend.board')}
              </span>
            </span>
          </div>

          <div className="feed">
            {activities.map((activity) => {
              if (activity.kind === 'message') {
                const agent = agentActor(activity)
                const person = personById(activity.actorId)
                const mark = marker(activity)
                const body = text(activity, 'text') ?? ''
                const attachments = Array.isArray(activity.data.attachments)
                  ? (activity.data.attachments as { name: string; url: string }[])
                  : []
                return (
                  <div className={`msg ${activity.voice === 'team' ? 'team' : ''}`} key={activity.id}>
                    {agent ? (
                      <AgentAvatar imageUrl={agent.imageUrl} size="lg" />
                    ) : (
                      <Avatar person={person ?? { name: actorName(activity) }} size="lg" />
                    )}
                    <div>
                      <div className="who">
                        {actorName(activity)}
                        {agent ? <AgentTag /> : null}
                        <span className="where">
                          <Icon name={mark.icon} size={12} />
                          {mark.label}
                        </span>
                      </div>
                      <div className="msg-text">
                        <Mentions value={body} people={people} />
                      </div>
                      {attachments.map((file) => (
                        <a
                          key={file.url}
                          className="attachment"
                          href={file.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Icon name="file" size={13} />
                          {file.name}
                        </a>
                      ))}
                    </div>
                  </div>
                )
              }
              if (activity.kind === 'internal_note') {
                const agent = agentActor(activity)
                return (
                  <div className="msg note" key={activity.id}>
                    {agent ? (
                      <AgentAvatar imageUrl={agent.imageUrl} size="lg" />
                    ) : (
                      <Avatar
                        person={personById(activity.actorId) ?? { name: actorName(activity) }}
                        size="lg"
                      />
                    )}
                    <div>
                      <div className="who">
                        {actorName(activity)}
                        {agent ? <AgentTag /> : null}
                        <span className="where">
                          <Icon name="lock" size={12} />
                          {t('note.label')} · {t('note.hint')} · {clock(activity.at, locale)}
                        </span>
                      </div>
                      <div className="msg-text">
                        <Mentions value={text(activity, 'text') ?? ''} people={people} />
                      </div>
                    </div>
                  </div>
                )
              }
              if (activity.kind === 'agent_work') {
                const calls = typeof activity.data.calls === 'number' ? activity.data.calls : 1
                return (
                  <div className="tool" key={activity.id}>
                    <AgentAvatar imageUrl={picture} size="sm" />
                    {t('ev.agentWork')}
                    <span className="muted end">{plural('ev.calls', calls)}</span>
                  </div>
                )
              }
              const line = renderEvent(activity)
              if (!line) return null
              return (
                <div className="event" key={activity.id}>
                  {line}
                  <span className="muted"> · {ago(activity.at)}</span>
                </div>
              )
            })}
          </div>

          <div className="composer">
            <textarea
              aria-label={t('composer.label')}
              placeholder={t('composer.placeholder')}
              rows={3}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
            <div className="composer-foot">
              <fieldset className="segmented" aria-label={t('composer.target')}>
                <button
                  type="button"
                  className={target === 'slack' ? 'on' : ''}
                  aria-pressed={target === 'slack'}
                  onClick={() => setTarget('slack')}
                >
                  <Icon name={hasThread ? 'slack' : 'chat'} size={14} />
                  {hasThread ? t('composer.slack') : t('composer.reply')}
                </button>
                <button
                  type="button"
                  className={target === 'internal' ? 'on' : ''}
                  aria-pressed={target === 'internal'}
                  onClick={() => setTarget('internal')}
                >
                  <Icon name="lock" size={14} />
                  {t('composer.internal')}
                </button>
              </fieldset>
              <span className="muted small-text">
                {target === 'internal'
                  ? t('composer.internalHint')
                  : hasThread
                    ? t('composer.asYou')
                    : t('composer.hereOnly')}
              </span>
              <span className="spacer" />
              <button
                type="button"
                className="button small primary"
                disabled={!draft.trim() || sending}
                onClick={send}
              >
                {t('composer.send')}
              </button>
            </div>
          </div>
        </div>

        <aside className="side" aria-label={t('side.details')}>
          <div className="side-group">
            <label className="prop">
              <StageGlyph stage={request.stage} />
              <span className="visually-hidden">{t('side.stage')}</span>
              <select
                value={request.stage}
                onChange={(event) =>
                  mutate('/stage', 'POST', {
                    stage: event.target.value,
                    resolution: event.target.value === 'done' ? 'resolved' : undefined,
                  })
                }
              >
                {STAGES.map((stage) => (
                  <option key={stage} value={stage}>
                    {t(`stage.${stage}`)}
                  </option>
                ))}
              </select>
            </label>
            {done ? (
              <label className="prop">
                <Icon name="check-circle" size={15} />
                <span className="visually-hidden">{t('side.resolution')}</span>
                <select
                  value={request.resolution ?? 'resolved'}
                  onChange={(event) =>
                    mutate('/stage', 'POST', { stage: 'done', resolution: event.target.value })
                  }
                >
                  {RESOLUTIONS.map((resolution) => (
                    <option key={resolution} value={resolution}>
                      {t(`resolution.${resolution}`)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="prop">
              <Icon name="rows" size={15} />
              <span className="visually-hidden">{t('side.priority')}</span>
              <select
                value={request.priority}
                onChange={(event) => mutate('', 'PATCH', { priority: event.target.value })}
              >
                {PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {t(`priority.${priority}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="prop">
              {owner ? <Avatar person={owner} /> : <Icon name="user" size={15} />}
              <span className="visually-hidden">{t('side.owner')}</span>
              <select
                value={request.ownerId ?? ''}
                onChange={(event) => mutate('/owner', 'POST', { ownerId: event.target.value || null })}
              >
                <option value="">{t('common.unassigned')}</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <hr />
          <div className="side-group">
            <div className="label">{t('side.requester')}</div>
            <div className="prop static">
              {isBotPerson(board, requester) ? (
                <AgentAvatar imageUrl={requester?.avatarUrl} />
              ) : (
                <Avatar person={requester ?? { name: '?' }} />
              )}
              {requester?.name ?? request.requesterId}
              {isBotPerson(board, requester) ? <AgentTag /> : null}
            </div>
          </div>
          <hr />
          <div className="side-group">
            <div className="label">{t('side.classification')}</div>
            {board ? (
              <label className="field-row">
                <span>{t('side.type')}</span>
                <select
                  value={request.type ?? ''}
                  onChange={(event) => mutate('', 'PATCH', { type: event.target.value })}
                >
                  {request.type ? null : <option value="">{t('common.none')}</option>}
                  {board.settings.types.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {board?.settings.fields.map((field) => (
              <FieldEditor
                key={field.key}
                field={field}
                value={request.fields[field.key] ?? ''}
                people={people}
                onSave={(value) => mutate('', 'PATCH', { fields: { [field.key]: value } })}
              />
            ))}
          </div>
          <hr />
          <div className="side-group">
            <div className="label">{t('side.details')}</div>
            <div className="kv">
              {t('side.origin')}
              <b>{t(originLabel)}</b>
            </div>
            <div className="kv">
              {t('side.opened')}
              <b>{dateTime(request.createdAt, locale)}</b>
            </div>
            <div className="kv">
              {done ? t('side.closed') : t('side.openFor')}
              <b>{done && request.closedAt ? dateTime(request.closedAt, locale) : ago(request.createdAt)}</b>
            </div>
          </div>
          {movedFrom || movedTo.length > 0 || pullRequest ? (
            <>
              <hr />
              <div className="side-group">
                <div className="label">{t('side.linked')}</div>
                {movedFrom ? (
                  <div className="kv">
                    {t('side.movedFrom')}
                    <Link to={`/r/${encodeURIComponent(movedFrom.id)}`} className="code">
                      {movedFrom.id}
                    </Link>
                  </div>
                ) : null}
                {movedTo.map((id) => (
                  <div className="kv" key={id}>
                    {t('side.movedTo')}
                    <Link to={`/r/${encodeURIComponent(id)}`} className="code">
                      {id}
                    </Link>
                  </div>
                ))}
                {pullRequest ? (
                  <div className="kv">
                    {t('side.pr')}
                    <a href={text(pullRequest, 'url')} target="_blank" rel="noreferrer" className="code">
                      {text(pullRequest, 'label') ?? 'PR'}
                    </a>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </aside>
      </div>
      {moving ? <MoveSheet request={request} onClose={() => setMoving(false)} /> : null}
    </>
  )
}

function FieldEditor({
  field,
  value,
  people,
  onSave,
}: {
  field: Board['settings']['fields'][number]
  value: string
  people: PublicPerson[]
  onSave: (value: string) => Promise<void>
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])

  if (field.kind === 'select' || field.kind === 'person') {
    const options =
      field.kind === 'select'
        ? (field.options ?? [])
        : people.map((person) => ({ value: person.id, label: person.name }))
    return (
      <label className="field-row">
        <span>{field.label}</span>
        <select value={value} onChange={(event) => onSave(event.target.value)}>
          <option value="">{t('common.none')}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <label className="field-row">
      <span>{field.label}</span>
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) void onSave(draft)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
    </label>
  )
}
