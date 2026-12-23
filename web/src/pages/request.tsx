import { type ReactNode, useEffect, useState } from 'react'
import { fieldApplies, readList } from '../../../src/domain/field-rules.js'
import { isBotPerson } from '../agent.js'
import { type Activity, api, type Request, type RequestDetail } from '../api.js'
import { Attachments } from '../components/attachments.js'
import { Bar } from '../components/bar.js'
import { Icon } from '../components/icons.js'
import { RequestList } from '../components/list-field.js'
import { PriorityGlyph, PropertyRow, PropertySelect, PropertyText, TypeDot } from '../components/property.js'
import { PropertyRecord } from '../components/record-picker.js'
import { Clamp, RichText, RichTextProvider } from '../components/rich-text.js'
import { AgentAvatar, AgentTag, Avatar, Empty, RequestSkeleton, StageGlyph } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, dateTime, slackLink } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { glyphStage, RESOLUTIONS, resolutionText, stagesOf, stageText } from '../stages.js'
import { MoveSheet } from './move-sheet.js'
import { activityText, descriptionBody, openingOf, RequestFeed } from './request-feed.js'

const PRIORITIES = ['high', 'medium', 'low'] as const
const text = activityText

function RequestDescription({ request }: { request: Request }) {
  const { t } = useI18n()
  const body = descriptionBody(request)
  const files = request.attachments ?? []
  if (!body && files.length === 0) return null
  return (
    <section className="description" aria-label={t('req.description')}>
      <div className="label">{t('req.description')}</div>
      {body ? (
        <div className="description-text">
          <RichText value={body} />
        </div>
      ) : null}
      <Attachments files={files} base={`/api/requests/${encodeURIComponent(request.id)}/attachments`} />
    </section>
  )
}

function Handoff({
  handoff,
  open,
  onToggle,
  actions,
}: {
  handoff: Activity
  open: boolean
  onToggle: () => void
  actions: ReactNode
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const needs = text(handoff, 'title')
  const diagnosis = text(handoff, 'diagnosis')
  const prompt = text(handoff, 'prompt')

  const copyPrompt = async (value: string) => {
    await navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <section className="handoff" aria-label={t('handoff.label')}>
      <div className="handoff-head">
        <div className="label">{t('handoff.label')}</div>
        <button type="button" className="link-button" onClick={onToggle} aria-expanded={open}>
          {open ? t('handoff.minimize') : t('handoff.expand')}
          <Icon name={open ? 'caret-up' : 'caret-down'} size={12} />
        </button>
      </div>
      <div className={`handoff-title ${open ? '' : 'one-line'}`}>
        <RichText value={needs ?? t('handoff.title')} dialect="markdown" />
      </div>
      {open ? (
        <>
          {diagnosis ? (
            <div className="handoff-checked">
              <div className="label">{t('handoff.checked')}</div>
              <Clamp>
                <RichText value={diagnosis} dialect="markdown" />
              </Clamp>
            </div>
          ) : null}
          {prompt || actions ? (
            <div className="handoff-actions">
              {actions}
              {prompt ? (
                <button type="button" className="button small" onClick={() => copyPrompt(prompt)}>
                  <Icon name={copied ? 'check' : 'clipboard'} size={15} />
                  {copied ? t('common.copied') : t('handoff.copy')}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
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
  const [handoffChoice, setHandoffChoice] = useState<boolean | undefined>(undefined)

  const request = detail.data?.request
  useEffect(() => {
    if (request) setTitle(request.title)
  }, [request?.title, request])

  if (detail.error && !detail.data) {
    const missing = (detail.error as { status?: number }).status === 404
    return <Empty>{missing ? t('common.notFound') : t('common.error')}</Empty>
  }
  if (!detail.data || !request) return <RequestSkeleton />

  const { activities, board, canManage, movedFrom } = detail.data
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
  const members = board?.settings.access?.members
  const assignable = members ? people.filter((person) => members.includes(person.id)) : people
  const hasThread = Boolean(request.slack)
  const handoff = [...activities].reverse().find((activity) => activity.kind === 'handoff')
  const handoffOpen = handoffChoice ?? !(done || request.stage === 'waiting_requester')
  const opening = openingOf(request, activities)
  const messageCount = activities.filter((activity) => activity.kind === 'message').length + (opening ? 1 : 0)
  const movedTo = activities
    .filter((activity) => activity.kind === 'moved' && text(activity, 'to'))
    .map((activity) => text(activity, 'to') as string)
  const pullRequest = [...activities]
    .reverse()
    .find((activity) => activity.kind === 'pull_request' && text(activity, 'url'))

  const definitions = board?.settings.fields ?? []
  const shownFields = definitions.filter(
    (field) =>
      Boolean(request.fields[field.key]) || fieldApplies(field, definitions, request.type, request.fields),
  )
  const isListed = (field: (typeof definitions)[number]) =>
    field.kind === 'list' && (!request.fields[field.key] || Boolean(readList(request.fields[field.key])))
  const lists = shownFields.filter(
    (field) => isListed(field) && (canManage || Boolean(request.fields[field.key])),
  )
  const sideFields = shownFields.filter((field) => !isListed(field))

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

  return (
    <RichTextProvider>
      <Bar back={`/b/${encodeURIComponent(request.boardId)}`}>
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
        {canManage ? (
          <button type="button" className="button small" onClick={() => setMoving(true)}>
            <Icon name="bend-up-right" size={15} />
            {t('req.move')}
          </button>
        ) : null}
        {!canManage ? null : done ? (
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
      </Bar>
      <div className="request-body">
        <div className="doc">
          <div>
            <textarea
              className="title-input"
              rows={1}
              aria-label={t('req.titleEdit')}
              value={title}
              readOnly={!canManage}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => {
                const next = title.trim()
                if (next && next !== request.title) void mutate('', 'PATCH', { title: next })
                else setTitle(request.title)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                event.currentTarget.blur()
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
            <Handoff
              handoff={handoff}
              open={handoffOpen}
              onToggle={() => setHandoffChoice(!handoffOpen)}
              actions={
                done ? null : (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => mutate('/stage', 'POST', { stage: 'done', resolution: 'resolved' })}
                  >
                    <Icon name="check" size={15} />
                    {t('handoff.complete')}
                  </button>
                )
              }
            />
          ) : null}

          {lists.map((field) => (
            <RequestList
              key={field.key}
              field={field}
              value={request.fields[field.key] ?? ''}
              canEdit={canManage}
              onSave={(value) => mutate('', 'PATCH', { fields: { [field.key]: value } })}
            />
          ))}

          {opening ? null : <RequestDescription request={request} />}

          <div className="activity-head">
            {t('activity.title')}
            <span className="muted">{plural('activity.count', messageCount)}</span>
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

          <RequestFeed request={request} board={board} activities={activities} />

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
              {canManage ? (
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
              ) : null}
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
          <div className="side-group props">
            <PropertySelect
              label={t('side.stage')}
              value={request.stage}
              options={stagesOf(board).map((stage) => ({
                key: stage,
                text: stageText(board, stage, t),
                glyph: <StageGlyph stage={glyphStage(board, stage)} />,
              }))}
              readOnly={!canManage}
              onChange={(stage) =>
                mutate('/stage', 'POST', { stage, resolution: stage === 'done' ? 'resolved' : undefined })
              }
            />
            {done ? (
              <PropertySelect
                label={t('side.resolution')}
                value={request.resolution ?? 'resolved'}
                options={RESOLUTIONS.map((resolution) => ({
                  key: resolution,
                  text: resolutionText(board, resolution, t),
                  glyph: <Icon name="check-circle" size={14} />,
                }))}
                readOnly={!canManage}
                onChange={(resolution) => mutate('/stage', 'POST', { stage: 'done', resolution })}
              />
            ) : null}
            <PropertySelect
              label={t('side.priority')}
              value={request.priority}
              options={PRIORITIES.map((priority) => ({
                key: priority,
                text: t(`priority.${priority}`),
                glyph: <PriorityGlyph level={priority} />,
              }))}
              readOnly={!canManage}
              onChange={(priority) => mutate('', 'PATCH', { priority })}
            />
            <PropertySelect
              label={t('side.owner')}
              value={request.ownerId ?? undefined}
              placeholder={t('common.unassigned')}
              clearText={t('common.unassigned')}
              options={assignable.map((person) => ({
                key: person.id,
                text: person.name,
                glyph: <Avatar person={person} size="sm" />,
              }))}
              readOnly={!canManage}
              onChange={(ownerId) => mutate('/owner', 'POST', { ownerId: ownerId || null })}
            />
            <PropertyRow label={t('side.requester')}>
              <div className="prop-static">
                {isBotPerson(board, requester) ? (
                  <AgentAvatar imageUrl={requester?.avatarUrl} size="sm" />
                ) : (
                  <Avatar person={requester ?? { name: '?' }} size="sm" />
                )}
                <span className="option-name">{requester?.name ?? request.requesterId}</span>
                {isBotPerson(board, requester) ? <AgentTag /> : null}
              </div>
            </PropertyRow>
          </div>
          {board && (board.settings.types.length > 0 || sideFields.length > 0) ? (
            <>
              <hr />
              <div className="side-group props">
                <div className="label">{t('side.classification')}</div>
                {board.settings.types.length > 0 ? (
                  <PropertySelect
                    label={t('side.type')}
                    value={request.type ?? undefined}
                    options={board.settings.types.map((option) => ({
                      key: option.key,
                      text: option.label,
                      glyph: <TypeDot color={option.color} />,
                    }))}
                    readOnly={!canManage}
                    onChange={(type) => mutate('', 'PATCH', { type })}
                  />
                ) : null}
                {sideFields.map((field) =>
                  field.kind === 'select' || field.kind === 'person' ? (
                    <PropertySelect
                      key={field.key}
                      label={field.label}
                      value={request.fields[field.key] || undefined}
                      placeholder={t('prop.empty')}
                      clearText={t('common.none')}
                      options={
                        field.kind === 'select'
                          ? (field.options ?? []).map((option) => ({ key: option.value, text: option.label }))
                          : people.map((person) => ({
                              key: person.id,
                              text: person.name,
                              glyph: <Avatar person={person} size="sm" />,
                            }))
                      }
                      readOnly={!canManage}
                      onChange={(value) => mutate('', 'PATCH', { fields: { [field.key]: value } })}
                    />
                  ) : field.kind === 'record' ? (
                    <PropertyRecord
                      key={field.key}
                      boardId={board.id}
                      field={field}
                      value={request.fields[field.key] || undefined}
                      readOnly={!canManage}
                      onChange={(fields) => mutate('', 'PATCH', { fields })}
                    />
                  ) : (
                    <PropertyText
                      key={field.key}
                      label={field.label}
                      type={field.kind === 'date' ? 'date' : 'text'}
                      value={request.fields[field.key] ?? ''}
                      placeholder={t('prop.empty')}
                      readOnly={!canManage || field.kind === 'list'}
                      onSave={(value) => mutate('', 'PATCH', { fields: { [field.key]: value } })}
                    />
                  ),
                )}
              </div>
            </>
          ) : null}
          <hr />
          <div className="side-group props">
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
              <div className="side-group props">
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
    </RichTextProvider>
  )
}
