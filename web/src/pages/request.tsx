import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { type Inline, parseMarkdown } from '../../../src/domain/markdown.js'
import { agentPicture, isBotPerson } from '../agent.js'
import { type Activity, api, type PublicPerson, type Request, type RequestDetail } from '../api.js'
import { Icon } from '../components/icons.js'
import { PriorityGlyph, PropertyRow, PropertySelect, PropertyText, TypeDot } from '../components/property.js'
import { PropertyRecord } from '../components/record-picker.js'
import { AgentAvatar, AgentTag, Avatar, Empty, RequestSkeleton, StageGlyph } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, clock, dateTime, type StageName, slackLink } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { glyphStage, RESOLUTIONS, resolutionText, stagesOf, stageText } from '../stages.js'
import { MoveSheet } from './move-sheet.js'

const PRIORITIES = ['high', 'medium', 'low'] as const
const WRITE_EVENTS: Record<string, MessageKey> = {
  done: 'ev.writesDone',
  failed: 'ev.writesFailed',
  cancelled: 'ev.writesCancelled',
  superseded: 'ev.writesSuperseded',
  expired: 'ev.writesExpired',
  interrupted: 'ev.writesInterrupted',
}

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

function keyed<T>(items: T[]): { key: string; value: T }[] {
  return items.map((value, position) => ({ key: `${position}:${JSON.stringify(value).slice(0, 40)}`, value }))
}

function InlineNodes({ nodes, people }: { nodes: Inline[]; people: PublicPerson[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        const key = `${index}:${node.kind}`
        if (node.kind === 'text') return <Mentions key={key} value={node.text} people={people} />
        if (node.kind === 'code') return <code key={key}>{node.text}</code>
        if (node.kind === 'link')
          return (
            <a key={key} href={node.href} target="_blank" rel="noreferrer">
              <InlineNodes nodes={node.children} people={people} />
            </a>
          )
        const Tag = node.kind === 'strong' ? 'strong' : node.kind === 'em' ? 'em' : 's'
        return (
          <Tag key={key}>
            <InlineNodes nodes={node.children} people={people} />
          </Tag>
        )
      })}
    </>
  )
}

function MarkdownText({ value, people }: { value: string; people: PublicPerson[] }) {
  return (
    <div className="md">
      {parseMarkdown(value).map((block, index) => {
        const key = `${index}:${block.kind}`
        if (block.kind === 'code')
          return (
            <pre key={key}>
              <code>{block.text}</code>
            </pre>
          )
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul'
          return (
            <List key={key}>
              {keyed(block.items).map((item) => (
                <li key={item.key}>
                  <InlineNodes nodes={item.value} people={people} />
                </li>
              ))}
            </List>
          )
        }
        if (block.kind === 'table')
          return (
            <div className="md-table" key={key}>
              <table>
                <thead>
                  <tr>
                    {keyed(block.header).map((cell) => (
                      <th key={cell.key}>
                        <InlineNodes nodes={cell.value} people={people} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keyed(block.rows).map((row) => (
                    <tr key={row.key}>
                      {keyed(row.value).map((cell) => (
                        <td key={cell.key}>
                          <InlineNodes nodes={cell.value} people={people} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        const Tag = block.kind === 'heading' ? 'h4' : block.kind === 'quote' ? 'blockquote' : 'p'
        return (
          <Tag key={key}>
            <InlineNodes nodes={block.children} people={people} />
          </Tag>
        )
      })}
    </div>
  )
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const IMAGE_EXTENSIONS: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}
const SLACK_FILE_LINE = /^<https:\/\/files\.slack\.com\/[^|>]+\|[^>]*>$/

function isImage(file: { name: string; mimetype?: string }): boolean {
  const declared = file.mimetype?.split(';')[0]?.trim().toLowerCase()
  if (declared && declared !== 'application/octet-stream') return IMAGE_TYPES.has(declared)
  return Boolean(IMAGE_EXTENSIONS[file.name.split('.').pop()?.toLowerCase() ?? ''])
}

function RequestDescription({ request, people }: { request: Request; people: PublicPerson[] }) {
  const { t } = useI18n()
  const body = request.description
    .split('\n')
    .filter((line) => !SLACK_FILE_LINE.test(line.trim()))
    .join('\n')
    .trim()
  const files = (request.attachments ?? []).map((file, index) => ({ ...file, index }))
  const images = files.filter(isImage)
  const others = files.filter((file) => !isImage(file))
  if (!body && files.length === 0) return null
  const base = `/api/requests/${encodeURIComponent(request.id)}/attachments`
  return (
    <section className="description" aria-label={t('req.description')}>
      <div className="label">{t('req.description')}</div>
      {body ? (
        <div className="description-text">
          <Mentions value={body} people={people} />
        </div>
      ) : null}
      {images.length > 0 ? (
        <div className="description-images">
          {images.map((image) => (
            <a key={image.index} href={`${base}/${image.index}`} target="_blank" rel="noreferrer">
              <img src={`${base}/${image.index}`} alt={image.name} loading="lazy" />
            </a>
          ))}
        </div>
      ) : null}
      {others.map((file) => (
        <a key={file.index} className="attachment" href={file.url} target="_blank" rel="noreferrer">
          <Icon name="file" size={13} />
          {file.name}
        </a>
      ))}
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
            resolution: resolutionText(
              board,
              (text(activity, 'resolution') ?? 'resolved') as (typeof RESOLUTIONS)[number],
              t,
            ).toLowerCase(),
          })
        }
        return to ? t('ev.stage', { actor, stage: stageText(board, to, t) }) : null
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
      case 'approval_requested': {
        const approver = personById(text(activity, 'approverId'))
        return t('ev.approvalRequested', {
          owner: approver?.name ?? t('ev.someone'),
          title: text(activity, 'title') ?? '',
        })
      }
      case 'approval_decided':
        return t(text(activity, 'decision') === 'approved' ? 'ev.approved' : 'ev.declined', {
          actor,
          title: text(activity, 'title') ?? '',
        })
      case 'writes_proposed':
        return t('ev.writesProposed', {
          requester: personById(request.requesterId)?.name ?? t('ev.someone'),
          label: text(activity, 'label') ?? '',
        })
      case 'writes_settled': {
        const key = WRITE_EVENTS[text(activity, 'status') ?? '']
        return key ? t(key, { actor, label: text(activity, 'label') ?? '' }) : null
      }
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
      </div>
      <div className="request-body">
        <div className="doc">
          <div>
            <input
              className="title-input"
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

          <RequestDescription request={request} people={people} />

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
                        {agent ? (
                          <MarkdownText value={body} people={people} />
                        ) : (
                          <Mentions value={body} people={people} />
                        )}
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
          {board && (board.settings.types.length > 0 || board.settings.fields.length > 0) ? (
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
                {board.settings.fields.map((field) =>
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
                      readOnly={!canManage}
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
    </>
  )
}
