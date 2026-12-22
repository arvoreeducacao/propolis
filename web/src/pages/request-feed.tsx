import { type ReactNode, useState } from 'react'
import { conversationItems } from '../../../src/domain/conversation.js'
import { agentPicture, isBotPerson } from '../agent.js'
import type { Activity, Attachment, Board, Request } from '../api.js'
import { Attachments } from '../components/attachments.js'
import { Icon, type IconName } from '../components/icons.js'
import { AddReaction, ReactionPills, useReactions } from '../components/reactions.js'
import { Clamp, RichText } from '../components/rich-text.js'
import { AgentAvatar, AgentTag, Avatar } from '../components/ui.js'
import { useAppData } from '../data.js'
import { clock, dateTime, dayLabel, type StageName } from '../format.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { type RESOLUTIONS, resolutionText, stageText } from '../stages.js'

const WRITE_EVENTS: Record<string, MessageKey> = {
  done: 'ev.writesDone',
  failed: 'ev.writesFailed',
  cancelled: 'ev.writesCancelled',
  superseded: 'ev.writesSuperseded',
  expired: 'ev.writesExpired',
  interrupted: 'ev.writesInterrupted',
}
const SLACK_FILE_LINE = /^<https:\/\/files\.slack\.com\/[^|>]+\|[^>]*>$/

export function activityText(activity: Activity, key: string): string | undefined {
  const value = activity.data[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function descriptionBody(request: Request): string {
  return request.description
    .split('\n')
    .filter((line) => !SLACK_FILE_LINE.test(line.trim()))
    .join('\n')
    .trim()
}

export function openingOf(request: Request, activities: Activity[]): Activity | undefined {
  const created = activities.find((activity) => activity.kind === 'created')
  const hasContent = descriptionBody(request).length > 0 || (request.attachments ?? []).length > 0
  return created?.origin === 'slack' && hasContent ? created : undefined
}

export function RequestFeed({
  request,
  board,
  activities,
}: {
  request: Request
  board: Board | undefined
  activities: Activity[]
}) {
  const { t, plural, locale } = useI18n()
  const { personById } = useAppData()
  const { views, toggle } = useReactions(request.id)
  const picture = agentPicture(board)
  const agentName = board?.settings.agent?.name || t('agent.tag')
  const hasThread = Boolean(request.slack)
  const opening = openingOf(request, activities)
  const base = `/api/requests/${encodeURIComponent(request.id)}`

  const authorId = (activity: Activity) => (activity === opening ? request.requesterId : activity.actorId)

  const agentActor = (activity: Activity): { imageUrl?: string } | undefined => {
    const person = personById(authorId(activity))
    if (person && isBotPerson(board, person)) return { imageUrl: person.avatarUrl }
    if (activity.voice === 'agent' || (!person && activity.origin === 'agent')) return { imageUrl: picture }
    return undefined
  }

  const knownActor = (activity: Activity): string | undefined => {
    const person = personById(authorId(activity))
    if (person) return person.name
    if (activity.voice === 'agent' || activity.origin === 'agent') return agentName
    return activityText(activity, 'authorName') ?? (activity.origin === 'system' ? t('ev.system') : undefined)
  }

  const actorName = (activity: Activity): string => knownActor(activity) ?? t('ev.someone')

  const eventText = (activity: Activity): string | null => {
    const known = knownActor(activity)
    const actor = known ?? t('ev.someone')
    const by = (key: MessageKey, anonymous: MessageKey, values: Record<string, string> = {}) =>
      known ? t(key, { actor: known, ...values }) : t(anonymous, values)
    switch (activity.kind) {
      case 'stage_changed': {
        const to = activityText(activity, 'to') as StageName | undefined
        if (!to) return null
        if (to !== 'done') return by('ev.stage', 'ev.stageAnonymous', { stage: stageText(board, to, t) })
        const resolution = (activityText(activity, 'resolution') ??
          'resolved') as (typeof RESOLUTIONS)[number]
        return by('ev.done', 'ev.doneAnonymous', {
          resolution: resolutionText(board, resolution, t).toLowerCase(),
        })
      }
      case 'owner_changed': {
        const next = personById(activityText(activity, 'to'))
        return next
          ? by('ev.owner', 'ev.ownerAnonymous', { owner: next.name })
          : by('ev.unassigned', 'ev.unassignedAnonymous')
      }
      case 'moved': {
        const to = activityText(activity, 'to')
        const from = activityText(activity, 'from')
        return to ? t('ev.movedTo', { id: to }) : from ? t('ev.movedFrom', { id: from }) : null
      }
      case 'created':
        return by('ev.created', 'ev.createdAnonymous')
      case 'fields_changed':
        return by('ev.fields', 'ev.fieldsAnonymous')
      case 'pull_request':
        return t('ev.pr')
      case 'approval_requested': {
        const approver = personById(activityText(activity, 'approverId'))
        return t('ev.approvalRequested', {
          owner: approver?.name ?? t('ev.someone'),
          title: activityText(activity, 'title') ?? '',
        })
      }
      case 'approval_decided':
        return t(activityText(activity, 'decision') === 'approved' ? 'ev.approved' : 'ev.declined', {
          actor,
          title: activityText(activity, 'title') ?? '',
        })
      case 'writes_proposed':
        return t('ev.writesProposed', {
          requester: personById(request.requesterId)?.name ?? t('ev.someone'),
          label: activityText(activity, 'label') ?? '',
        })
      case 'writes_settled': {
        const key = WRITE_EVENTS[activityText(activity, 'status') ?? '']
        return key ? t(key, { actor, label: activityText(activity, 'label') ?? '' }) : null
      }
      default:
        return null
    }
  }

  const marker = (activity: Activity): { icon: IconName; label: string } => {
    if (activity.origin === 'slack') return { icon: 'slack', label: t('marker.slack') }
    if (activity.origin === 'agent') return { icon: 'sparkle', label: t('marker.agent') }
    if (activity.origin === 'board')
      return { icon: 'hexagon', label: t(hasThread ? 'marker.boardSlack' : 'marker.board') }
    return { icon: 'plug', label: t('marker.tool') }
  }

  const picturing = (activity: Activity) => {
    const agent = agentActor(activity)
    return agent ? (
      <AgentAvatar imageUrl={agent.imageUrl} size="lg" />
    ) : (
      <Avatar person={personById(authorId(activity)) ?? { name: actorName(activity) }} size="lg" />
    )
  }

  const time = (activity: Activity) => (
    <time dateTime={activity.at} title={dateTime(activity.at, locale)}>
      {clock(activity.at, locale)}
    </time>
  )

  const message = (activity: Activity, continued: boolean) => {
    const agent = agentActor(activity)
    const mark = marker(activity)
    const isOpening = activity === opening
    const body = isOpening ? descriptionBody(request) : (activityText(activity, 'text') ?? '')
    const files = isOpening
      ? (request.attachments ?? [])
      : Array.isArray(activity.data.attachments)
        ? (activity.data.attachments as Attachment[])
        : []
    const own = views[activity.id] ?? []
    return (
      <article
        className={`msg ${continued ? 'continued' : ''}`}
        aria-label={`${actorName(activity)}, ${dateTime(activity.at, locale)}`}
      >
        {continued ? <span className="msg-gutter">{time(activity)}</span> : picturing(activity)}
        <div className="msg-body">
          {continued ? null : (
            <div className="who">
              {actorName(activity)}
              {agent ? <AgentTag /> : null}
              <span className="where">
                {time(activity)}
                <span role="img" aria-label={mark.label} title={mark.label}>
                  <Icon name={mark.icon} size={12} />
                </span>
              </span>
            </div>
          )}
          {body ? (
            <div className="msg-text">
              <RichText value={body} dialect={agent ? 'markdown' : 'slack'} />
            </div>
          ) : null}
          <Attachments
            files={files}
            base={isOpening ? `${base}/attachments` : `${base}/messages/${activity.id}/attachments`}
          />
          <ReactionPills messageId={activity.id} views={own} toggle={toggle} />
        </div>
        {own.length === 0 ? (
          <AddReaction messageId={activity.id} views={own} toggle={toggle} floating />
        ) : null}
      </article>
    )
  }

  const note = (activity: Activity) => (
    <article
      className="msg note"
      key={activity.id}
      aria-label={`${t('note.label')}, ${actorName(activity)}, ${dateTime(activity.at, locale)}`}
    >
      {picturing(activity)}
      <div className="msg-body">
        <div className="who">
          {actorName(activity)}
          {agentActor(activity) ? <AgentTag /> : null}
          <span className="where">
            {time(activity)}
            <span className="note-tag" title={t('note.hint')}>
              <Icon name="lock" size={12} />
              {t('note.label')}
            </span>
          </span>
        </div>
        <div className="msg-text">
          <Clamp>
            <RichText
              value={activityText(activity, 'text') ?? ''}
              dialect={agentActor(activity) ? 'markdown' : 'slack'}
            />
          </Clamp>
        </div>
      </div>
    </article>
  )

  const items = conversationItems(activities, {
    openingId: opening?.id,
    isAgent: (activity) => Boolean(agentActor(activity)),
    showsEvent: (activity) => eventText(activity) !== null,
  })

  return (
    <div className="feed">
      {items.map((item): ReactNode => {
        switch (item.kind) {
          case 'day':
            return (
              <h3 className="day" key={item.key}>
                {dayLabel(item.at, locale, { today: t('day.today'), yesterday: t('day.yesterday') })}
              </h3>
            )
          case 'message':
            return (
              <div className={item.continued ? 'follows' : undefined} key={item.key}>
                {message(item.entry, item.continued)}
              </div>
            )
          case 'notes':
            return <NoteRun key={item.key} notes={item.entries} render={note} />
          case 'work': {
            const calls = typeof item.entry.data.calls === 'number' ? item.entry.data.calls : 1
            return (
              <div className="event" key={item.key}>
                <Icon name="sparkle" size={14} />
                <span>
                  {t('ev.agentWork')} · {plural('ev.calls', calls)}
                </span>
                {time(item.entry)}
              </div>
            )
          }
          default:
            return (
              <ul className="events" key={item.key}>
                {item.entries.map((activity) => (
                  <li className="event" key={activity.id}>
                    <span className="event-dot" />
                    <span>{eventText(activity)}</span>
                    {time(activity)}
                  </li>
                ))}
              </ul>
            )
        }
      })}
    </div>
  )
}

function NoteRun({ notes, render }: { notes: Activity[]; render: (note: Activity) => ReactNode }) {
  const { plural } = useI18n()
  const [open, setOpen] = useState(false)
  const earlier = notes.slice(0, -1)
  return (
    <div className="notes">
      {earlier.length > 0 && !open ? (
        <button type="button" className="more" onClick={() => setOpen(true)}>
          <Icon name="caret-down" size={12} />
          {plural('note.earlier', earlier.length)}
        </button>
      ) : null}
      {(open ? notes : notes.slice(-1)).map(render)}
    </div>
  )
}
