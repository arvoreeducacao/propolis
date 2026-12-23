import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  api,
  type InitiativeDetail,
  type InitiativeTask,
  type InitiativeWithCounts,
  type Milestone,
  type MilestoneStatus,
  type PublicPerson,
  type Stream,
  type TaskStatus,
} from '../api.js'
import { useCompact } from '../compact.js'
import { Bar } from '../components/bar.js'
import { Icon } from '../components/icons.js'
import { TypeDot } from '../components/property.js'
import { MilestoneDot, TaskCard, type TaskView } from '../components/task-card.js'
import { Avatar, BarSkeleton, Empty, EmptyState, Sheet } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { useKept } from '../kept.js'
import { Link, useRouter } from '../router.js'
import {
  addWeeks,
  defaultWindowStart,
  longDate,
  mondayOf,
  NO_WEEK,
  shortDate,
  today,
  weeksBetween,
} from '../weeks.js'
import { InitiativeBar, WeekPager } from './initiative-phone.js'

const WINDOW = 5
const VIEW_KEY = 'propolis.initiatives.view'
const NOBODY = ''

export const TASK_STATUS_LIST: TaskStatus[] = ['todo', 'doing', 'blocked', 'done']
export const MILESTONE_STATUS_LIST: MilestoneStatus[] = [
  'planned',
  'on_track',
  'at_risk',
  'off_track',
  'done',
]

function readView(): TaskView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'stream' ? 'stream' : 'person'
  } catch {
    return 'person'
  }
}

function InitiativesBar({ onNew }: { onNew: () => void }) {
  const { t } = useI18n()
  return (
    <Bar>
      <div className="crumb">
        <b>{t('nav.initiatives')}</b>
      </div>
      <span className="spacer" />
      <button type="button" className="button small primary" onClick={onNew}>
        <Icon name="plus" size={15} />
        {t('init.new')}
      </button>
    </Bar>
  )
}

export function InitiativesIndex() {
  const { t } = useI18n()
  const { navigate } = useRouter()
  const list = useApi<InitiativeWithCounts[]>('/initiatives')
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    const first = list.data?.find((initiative) => initiative.status === 'active') ?? list.data?.[0]
    if (first) navigate(`/initiatives/${encodeURIComponent(first.id)}`, { replace: true })
  }, [list.data, navigate])

  if (list.error && !list.data) return <Empty>{t('common.error')}</Empty>
  if (!list.data || list.data.length > 0) return <BarSkeleton />
  return (
    <>
      <InitiativesBar onNew={() => setCreating(true)} />
      <div className="board-empty">
        <EmptyState
          icon="calendar"
          title={t('init.emptyTitle')}
          actions={
            <button type="button" className="button primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={15} />
              {t('init.new')}
            </button>
          }
        >
          {t('init.emptyText')}
        </EmptyState>
      </div>
      {creating ? <NewInitiativeSheet onClose={() => setCreating(false)} /> : null}
    </>
  )
}

export interface TaskRow {
  key: string
  label: string
  sub?: string
  person?: PublicPerson
  color?: string
}

export function InitiativePage({ initiativeId }: { initiativeId: string }) {
  const { t, plural, locale } = useI18n()
  const { personById } = useAppData()
  const list = useApi<InitiativeWithCounts[]>('/initiatives', 30000)
  const compact = useCompact()
  const detail = useApi<InitiativeDetail>(`/initiatives/${encodeURIComponent(initiativeId)}`, 15000, compact)
  const [view, setView] = useState<TaskView>(readView)
  const [week, setWeek] = useKept<string | undefined>(`initiative.week.${initiativeId}`, undefined)
  const [windowStart, setWindowStart] = useState<string | undefined>(undefined)
  const [sheet, setSheet] = useState<
    | { kind: 'about' }
    | { kind: 'new' }
    | { kind: 'task' }
    | { kind: 'milestone'; milestone?: Milestone }
    | undefined
  >(undefined)

  const changeView = (next: TaskView) => {
    setView(next)
    try {
      localStorage.setItem(VIEW_KEY, next)
    } catch {}
  }

  const data = detail.data
  const initiative = data?.initiative
  const start = initiative
    ? (windowStart ?? defaultWindowStart(initiative.startsOn, initiative.endsOn, WINDOW))
    : undefined
  const weeks = useMemo(
    () => (start ? Array.from({ length: WINDOW }, (_, index) => addWeeks(start, index)) : []),
    [start],
  )

  if (detail.error && !data) {
    const missing = (detail.error as { status?: number }).status === 404
    return <Empty>{missing ? t('init.notFound') : t('common.error')}</Empty>
  }
  if (!data || !initiative || !start) return <BarSkeleton />

  const { tasks, streams, milestones } = data
  const streamById = new Map(streams.map((stream) => [stream.id, stream]))
  const current = mondayOf(today())
  const unweeked = tasks.filter((task) => !task.week)
  const columns = unweeked.length ? [...weeks, NO_WEEK] : weeks
  const earlier = tasks.filter((task) => task.week && task.week < (weeks[0] as string)).length
  const later = tasks.filter((task) => task.week && task.week > (weeks[weeks.length - 1] as string)).length
  const windowMilestones = milestones.filter((milestone) => weeks.includes(mondayOf(milestone.dueOn)))

  const rows: TaskRow[] =
    view === 'person'
      ? [
          ...[...new Set(tasks.map((task) => task.ownerId).filter((id): id is string => Boolean(id)))]
            .map((id) => {
              const person = personById(id)
              return { key: id, label: person?.name ?? id, person: person ?? { id, name: id } }
            })
            .sort((a, b) => a.label.localeCompare(b.label, locale)),
          ...(tasks.some((task) => !task.ownerId) ? [{ key: NOBODY, label: t('init.noOwner') }] : []),
        ]
      : [
          ...streams.map((stream) => ({
            key: stream.id,
            label: stream.name,
            sub: stream.goal,
            color: stream.color,
          })),
          ...(tasks.some((task) => !task.streamId || !streamById.has(task.streamId))
            ? [{ key: NOBODY, label: t('init.noStream') }]
            : []),
        ]

  const rowOf = (task: InitiativeTask) =>
    view === 'person'
      ? (task.ownerId ?? NOBODY)
      : task.streamId && streamById.has(task.streamId)
        ? task.streamId
        : NOBODY

  const cellTasks = (row: string, column: string) =>
    tasks
      .filter((task) => rowOf(task) === row && (column === NO_WEEK ? !task.week : task.week === column))
      .sort((a, b) => a.position - b.position || a.number - b.number)

  const weekHint = (week: string): string => {
    if (week === current) return t('init.thisWeek')
    if (week === addWeeks(current, 1)) return t('init.nextWeek')
    if (week === addWeeks(current, -1)) return t('init.lastWeek')
    return ''
  }

  const tabs = (list.data ?? []).filter(
    (candidate) => candidate.status === 'active' || candidate.id === initiative.id,
  )
  const reload = async () => {
    await Promise.all([detail.reload(), list.reload()])
  }
  const template = `176px repeat(${columns.length}, minmax(152px, 1fr))`

  return (
    <>
      {compact ? (
        <>
          <InitiativeBar
            initiative={initiative}
            initiatives={tabs}
            view={view}
            onView={changeView}
            onAbout={() => setSheet({ kind: 'about' })}
            onNewInitiative={() => setSheet({ kind: 'new' })}
            onNewTask={() => setSheet({ kind: 'task' })}
          />
          <WeekPager
            detail={data}
            rows={rows}
            rowOf={rowOf}
            view={view}
            week={week}
            onWeek={setWeek}
            onMilestone={(milestone) => setSheet({ kind: 'milestone', milestone })}
          />
        </>
      ) : (
        <>
          <Bar>
            <div className="crumb">
              <b>{t('nav.initiatives')}</b>
            </div>
            {initiative.status === 'archived' ? (
              <span className="tag">{t('init.status.archived')}</span>
            ) : null}
            <span className="spacer" />
            <fieldset className="segmented" aria-label={t('init.view')}>
              {(['person', 'stream'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={view === option ? 'on' : ''}
                  aria-pressed={view === option}
                  onClick={() => changeView(option)}
                >
                  <Icon name={option === 'person' ? 'user' : 'rows'} size={14} />
                  {t(option === 'person' ? 'init.byPerson' : 'init.byStream')}
                </button>
              ))}
            </fieldset>
            <button type="button" className="button small" onClick={() => setSheet({ kind: 'about' })}>
              <Icon name="text" size={15} />
              {t('init.about')}
            </button>
            <button type="button" className="button small primary" onClick={() => setSheet({ kind: 'task' })}>
              <Icon name="plus" size={15} />
              {t('init.newTask')}
            </button>
          </Bar>
          <div className="subbar">
            {tabs.map((tab) => (
              <Link
                key={tab.id}
                to={`/initiatives/${encodeURIComponent(tab.id)}`}
                className={`tab ${tab.id === initiative.id ? 'on' : ''}`}
                aria-current={tab.id === initiative.id ? 'page' : undefined}
              >
                {tab.name}
                <span className="count">{tab.openCount}</span>
              </Link>
            ))}
            <button type="button" className="tab add-tab" onClick={() => setSheet({ kind: 'new' })}>
              <Icon name="plus" size={14} />
              {t('init.new')}
            </button>
          </div>
          <div className="board-scroll">
            <div
              className="roadmap"
              style={{ gridTemplateColumns: template, minWidth: `${176 + columns.length * 152}px` }}
            >
              <div className="roadmap-corner">
                <span>{t(view === 'person' ? 'init.person' : 'init.stream')}</span>
                <div className="week-nav">
                  <button
                    type="button"
                    className="icon-button tiny"
                    aria-label={t('init.previous')}
                    title={earlier ? plural('init.outside', earlier) : undefined}
                    onClick={() => setWindowStart(addWeeks(start, -1))}
                  >
                    <Icon name="caret-left" size={14} />
                  </button>
                  {earlier ? <span className="week-count">{earlier}</span> : null}
                  <button
                    type="button"
                    className="button tiny"
                    onClick={() => setWindowStart(addWeeks(current, -1))}
                  >
                    {t('init.today')}
                  </button>
                  {later ? <span className="week-count">{later}</span> : null}
                  <button
                    type="button"
                    className="icon-button tiny"
                    aria-label={t('init.next')}
                    title={later ? plural('init.outside', later) : undefined}
                    onClick={() => setWindowStart(addWeeks(start, 1))}
                  >
                    <Icon name="caret-right" size={14} />
                  </button>
                </div>
              </div>
              {columns.map((column) => (
                <div
                  key={column}
                  className={`roadmap-head ${column === current ? 'now' : ''} ${
                    column !== NO_WEEK &&
                    (column < mondayOf(initiative.startsOn) || column > mondayOf(initiative.endsOn))
                      ? 'outside'
                      : ''
                  }`}
                >
                  {column === NO_WEEK ? t('init.noWeek') : shortDate(column, locale)}
                  <small>{column === NO_WEEK ? '' : weekHint(column) || ' '}</small>
                </div>
              ))}

              {windowMilestones.length > 0 ? (
                <>
                  <div className="roadmap-row-head milestone-head">
                    <Icon name="flag" size={14} />
                    {t('init.milestones')}
                  </div>
                  {columns.map((column) => (
                    <div
                      key={`m-${column}`}
                      className={`roadmap-cell milestone-cell ${column === current ? 'now' : ''}`}
                    >
                      {windowMilestones
                        .filter((milestone) => column !== NO_WEEK && mondayOf(milestone.dueOn) === column)
                        .map((milestone) => (
                          <button
                            key={milestone.id}
                            type="button"
                            className="milestone-chip"
                            onClick={() => setSheet({ kind: 'milestone', milestone })}
                          >
                            <span className="milestone-title">
                              <MilestoneDot status={milestone.status} />
                              {milestone.title}
                            </span>
                            <small>
                              {shortDate(milestone.dueOn, locale)} ·{' '}
                              {t(`ms.status.${milestone.status}` as MessageKey)}
                            </small>
                          </button>
                        ))}
                    </div>
                  ))}
                </>
              ) : null}

              {rows.length === 0 ? <div className="roadmap-empty">{t('init.emptyGrid')}</div> : null}
              {rows.map((row) => (
                <Fragment key={row.key || 'nobody'}>
                  <div className="roadmap-row-head">
                    {row.person ? <Avatar person={row.person} /> : null}
                    {row.color ? <TypeDot color={row.color} /> : null}
                    <div className="roadmap-row-name">
                      {row.label}
                      {row.sub ? <small>{row.sub}</small> : null}
                    </div>
                  </div>
                  {columns.map((column) => {
                    const items = cellTasks(row.key, column)
                    return (
                      <div
                        key={`${row.key}-${column}`}
                        className={`roadmap-cell ${column === current ? 'now' : ''}`}
                      >
                        {items.map((task) => (
                          <TaskCard
                            key={task.id}
                            task={task}
                            stream={task.streamId ? streamById.get(task.streamId) : undefined}
                            owner={personById(task.ownerId)}
                            view={view}
                          />
                        ))}
                        {items.length === 0 &&
                        view === 'person' &&
                        row.key !== NOBODY &&
                        column !== NO_WEEK ? (
                          <div className="free-cell">{t('init.free')}</div>
                        ) : null}
                      </div>
                    )
                  })}
                </Fragment>
              ))}
            </div>
          </div>
        </>
      )}
      {sheet?.kind === 'new' ? <NewInitiativeSheet onClose={() => setSheet(undefined)} /> : null}
      {sheet?.kind === 'task' ? (
        <NewTaskSheet
          initiative={initiative}
          streams={streams}
          shownWeek={compact ? week : undefined}
          onClose={() => setSheet(undefined)}
          onCreated={reload}
        />
      ) : null}
      {sheet?.kind === 'about' ? (
        <InitiativeSheet
          detail={data}
          onClose={() => setSheet(undefined)}
          onChange={reload}
          onNewMilestone={() => setSheet({ kind: 'milestone' })}
        />
      ) : null}
      {sheet?.kind === 'milestone' ? (
        <MilestoneSheet
          initiativeId={initiative.id}
          milestone={sheet.milestone}
          onClose={() => setSheet(undefined)}
          onChange={reload}
        />
      ) : null}
    </>
  )
}

function NewInitiativeSheet({ onClose }: { onClose: () => void }) {
  const { t } = useI18n()
  const { navigate } = useRouter()
  const [name, setName] = useState('')
  const [startsOn, setStartsOn] = useState(mondayOf(today()))
  const [endsOn, setEndsOn] = useState(addWeeks(mondayOf(today()), 6))
  const [error, setError] = useState(false)
  const valid = name.trim().length > 0 && startsOn && endsOn && endsOn >= startsOn

  const create = async () => {
    try {
      const created = await api<{ id: string }>('/initiatives', {
        method: 'POST',
        body: { name: name.trim(), startsOn, endsOn },
      })
      onClose()
      navigate(`/initiatives/${encodeURIComponent(created.id)}`)
    } catch {
      setError(true)
    }
  }

  return (
    <Sheet
      title={t('init.new')}
      lede={t('init.newLede')}
      onClose={onClose}
      footer={
        <button type="button" className="button primary" disabled={!valid} onClick={create}>
          {t('init.create')}
        </button>
      }
    >
      <div className="field-group">
        <label className="label" htmlFor="initiative-name">
          {t('init.name')}
        </label>
        <input
          id="initiative-name"
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="field-pair">
        <div className="field-group">
          <label className="label" htmlFor="initiative-start">
            {t('init.startsOn')}
          </label>
          <input
            id="initiative-start"
            type="date"
            className="input"
            value={startsOn}
            onChange={(event) => setStartsOn(event.target.value)}
          />
        </div>
        <div className="field-group">
          <label className="label" htmlFor="initiative-end">
            {t('init.endsOn')}
          </label>
          <input
            id="initiative-end"
            type="date"
            className="input"
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
          />
        </div>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {t('common.error')}
        </p>
      ) : null}
    </Sheet>
  )
}

function NewTaskSheet({
  initiative,
  streams,
  shownWeek,
  onClose,
  onCreated,
}: {
  initiative: InitiativeWithCounts
  streams: Stream[]
  shownWeek?: string
  onClose: () => void
  onCreated: () => Promise<void>
}) {
  const { t, locale } = useI18n()
  const { people, me } = useAppData()
  const weeks = weeksBetween(initiative.startsOn, initiative.endsOn)
  const current = mondayOf(today())
  const [title, setTitle] = useState('')
  const [streamId, setStreamId] = useState(streams[0]?.id ?? '')
  const [ownerId, setOwnerId] = useState(me.id)
  const [week, setWeek] = useState(() => {
    if (shownWeek === NO_WEEK) return ''
    if (shownWeek && weeks.includes(shownWeek)) return shownWeek
    return weeks.includes(current) ? current : (weeks[0] ?? '')
  })
  const [error, setError] = useState(false)

  const create = async () => {
    try {
      await api(`/initiatives/${encodeURIComponent(initiative.id)}/tasks`, {
        method: 'POST',
        body: {
          title: title.trim(),
          streamId: streamId || undefined,
          ownerId: ownerId || undefined,
          week: week || undefined,
        },
      })
      await onCreated()
      onClose()
    } catch {
      setError(true)
    }
  }

  return (
    <Sheet
      title={t('init.newTask')}
      lede={initiative.name}
      onClose={onClose}
      footer={
        <button type="button" className="button primary" disabled={!title.trim()} onClick={create}>
          {t('init.createTask')}
        </button>
      }
    >
      <div className="field-group">
        <label className="label" htmlFor="task-title">
          {t('task.title')}
        </label>
        <input
          id="task-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="field-group">
        <label className="label" htmlFor="task-stream">
          {t('task.stream')}
        </label>
        <select
          id="task-stream"
          className="input"
          value={streamId}
          onChange={(event) => setStreamId(event.target.value)}
        >
          <option value="">{t('init.noStream')}</option>
          {streams.map((stream) => (
            <option key={stream.id} value={stream.id}>
              {stream.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="task-owner">
          {t('task.owner')}
        </label>
        <select
          id="task-owner"
          className="input"
          value={ownerId}
          onChange={(event) => setOwnerId(event.target.value)}
        >
          <option value="">{t('init.noOwner')}</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="task-week">
          {t('task.week')}
        </label>
        <select
          id="task-week"
          className="input"
          value={week}
          onChange={(event) => setWeek(event.target.value)}
        >
          <option value="">{t('init.noWeek')}</option>
          {weeks.map((option) => (
            <option key={option} value={option}>
              {longDate(option, locale)}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {t('common.error')}
        </p>
      ) : null}
    </Sheet>
  )
}

function InitiativeSheet({
  detail,
  onClose,
  onChange,
  onNewMilestone,
}: {
  detail: InitiativeDetail
  onClose: () => void
  onChange: () => Promise<void>
  onNewMilestone: () => void
}) {
  const { t, locale } = useI18n()
  const { initiative, streams, milestones } = detail
  const [name, setName] = useState(initiative.name)
  const [description, setDescription] = useState(initiative.description)
  const [newStream, setNewStream] = useState('')
  const [newLink, setNewLink] = useState('')
  const base = `/initiatives/${encodeURIComponent(initiative.id)}`

  const patch = async (body: Record<string, unknown>) => {
    await api(base, { method: 'PATCH', body })
    await onChange()
  }

  const addStream = async () => {
    if (!newStream.trim()) return
    await api(`${base}/streams`, { method: 'POST', body: { name: newStream.trim() } })
    setNewStream('')
    await onChange()
  }

  const renameStream = async (stream: Stream, value: string) => {
    if (!value.trim() || value.trim() === stream.name) return
    await api(`${base}/streams/${encodeURIComponent(stream.id)}`, {
      method: 'PATCH',
      body: { name: value.trim() },
    })
    await onChange()
  }

  const addLink = async () => {
    const url = newLink.trim()
    if (!url) return
    await patch({ links: [...initiative.links, { url, title: url }] })
    setNewLink('')
  }

  const removeLink = async (index: number) => {
    await patch({ links: initiative.links.filter((_, position) => position !== index) })
  }

  return (
    <Sheet title={initiative.name} lede={t('init.aboutLede')} onClose={onClose}>
      <div className="field-group">
        <label className="label" htmlFor="about-name">
          {t('init.name')}
        </label>
        <input
          id="about-name"
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => {
            if (name.trim() && name.trim() !== initiative.name) void patch({ name: name.trim() })
          }}
        />
      </div>
      <div className="field-pair">
        <div className="field-group">
          <label className="label" htmlFor="about-start">
            {t('init.startsOn')}
          </label>
          <input
            id="about-start"
            type="date"
            className="input"
            defaultValue={initiative.startsOn}
            onBlur={(event) => {
              if (event.target.value && event.target.value !== initiative.startsOn)
                void patch({ startsOn: event.target.value })
            }}
          />
        </div>
        <div className="field-group">
          <label className="label" htmlFor="about-end">
            {t('init.endsOn')}
          </label>
          <input
            id="about-end"
            type="date"
            className="input"
            defaultValue={initiative.endsOn}
            onBlur={(event) => {
              if (event.target.value && event.target.value !== initiative.endsOn)
                void patch({ endsOn: event.target.value })
            }}
          />
        </div>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="about-status">
          {t('init.status')}
        </label>
        <select
          id="about-status"
          className="input"
          value={initiative.status}
          onChange={(event) => void patch({ status: event.target.value })}
        >
          <option value="active">{t('init.status.active')}</option>
          <option value="archived">{t('init.status.archived')}</option>
        </select>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="about-notes">
          {t('init.notes')}
        </label>
        <textarea
          id="about-notes"
          className="textarea notes-input"
          rows={10}
          placeholder={t('init.notesPlaceholder')}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={() => {
            if (description !== initiative.description) void patch({ description })
          }}
        />
      </div>

      <div className="field-group">
        <div className="label">{t('init.streams')}</div>
        <div className="list">
          {streams.map((stream) => (
            <div className="row plain stream-row" key={stream.id}>
              <TypeDot color={stream.color} />
              <input
                className="prop-input"
                aria-label={t('init.streamName')}
                defaultValue={stream.name}
                onBlur={(event) => void renameStream(stream, event.target.value)}
              />
            </div>
          ))}
          <div className="row plain stream-row">
            <Icon name="plus" size={14} />
            <input
              className="prop-input"
              placeholder={t('init.addStream')}
              aria-label={t('init.addStream')}
              value={newStream}
              onChange={(event) => setNewStream(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void addStream()
              }}
              onBlur={() => void addStream()}
            />
          </div>
        </div>
      </div>

      <div className="field-group">
        <div className="label">{t('init.links')}</div>
        <div className="list">
          {initiative.links.map((link, index) => (
            <div className="row plain stream-row" key={link.url}>
              <Icon name="link" size={14} />
              <a className="row-title link-title" href={link.url} target="_blank" rel="noreferrer">
                {link.title}
              </a>
              <button
                type="button"
                className="icon-button tiny"
                aria-label={t('common.remove')}
                onClick={() => void removeLink(index)}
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
              onKeyDown={(event) => {
                if (event.key === 'Enter') void addLink()
              }}
            />
          </div>
        </div>
      </div>

      <div className="field-group">
        <div className="label-row">
          <span className="label">{t('init.milestones')}</span>
          <button type="button" className="button tiny" onClick={onNewMilestone}>
            <Icon name="plus" size={12} />
            {t('init.newMilestone')}
          </button>
        </div>
        <div className="list">
          {milestones.length === 0 ? <p className="muted pad">{t('init.noMilestones')}</p> : null}
          {milestones.map((milestone) => (
            <div className="row plain" key={milestone.id}>
              <MilestoneDot status={milestone.status} />
              <div>
                <div className="row-title">{milestone.title}</div>
                <div className="row-sub">
                  {longDate(milestone.dueOn, locale)} · {t(`ms.status.${milestone.status}` as MessageKey)}
                  {milestone.initiativeId ? '' : ` · ${t('ms.shared')}`}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Sheet>
  )
}

export function MilestoneSheet({
  initiativeId,
  milestone,
  onClose,
  onChange,
}: {
  initiativeId: string
  milestone?: Milestone
  onClose: () => void
  onChange: () => Promise<void>
}) {
  const { t } = useI18n()
  const { people } = useAppData()
  const [title, setTitle] = useState(milestone?.title ?? '')
  const [goal, setGoal] = useState(milestone?.goal ?? '')
  const [dueOn, setDueOn] = useState(milestone?.dueOn ?? today())
  const [ownerId, setOwnerId] = useState(milestone?.ownerId ?? '')
  const [status, setStatus] = useState<MilestoneStatus>(milestone?.status ?? 'planned')
  const [notes, setNotes] = useState(milestone?.notes ?? '')
  const [url, setUrl] = useState(milestone?.url ?? '')
  const [shared, setShared] = useState(milestone ? !milestone.initiativeId : false)
  const [error, setError] = useState(false)

  const save = async () => {
    try {
      if (milestone) {
        await api(`/milestones/${encodeURIComponent(milestone.id)}`, {
          method: 'PATCH',
          body: {
            title: title.trim(),
            goal,
            dueOn,
            ownerId: ownerId || null,
            status,
            notes,
            url: url.trim() || null,
          },
        })
      } else {
        await api('/milestones', {
          method: 'POST',
          body: {
            title: title.trim(),
            goal,
            dueOn,
            ownerId: ownerId || undefined,
            status,
            notes,
            url: url.trim() || undefined,
            initiativeId: shared ? undefined : initiativeId,
          },
        })
      }
      await onChange()
      onClose()
    } catch {
      setError(true)
    }
  }

  return (
    <Sheet
      title={milestone ? milestone.title : t('init.newMilestone')}
      lede={milestone && !milestone.initiativeId ? t('ms.shared') : undefined}
      onClose={onClose}
      footer={
        <button type="button" className="button primary" disabled={!title.trim() || !dueOn} onClick={save}>
          {milestone ? t('init.save') : t('ms.create')}
        </button>
      }
    >
      <div className="field-group">
        <label className="label" htmlFor="ms-title">
          {t('ms.title')}
        </label>
        <input
          id="ms-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="field-group">
        <label className="label" htmlFor="ms-goal">
          {t('ms.goal')}
        </label>
        <textarea
          id="ms-goal"
          className="textarea"
          rows={3}
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
        />
      </div>
      <div className="field-pair">
        <div className="field-group">
          <label className="label" htmlFor="ms-date">
            {t('ms.dueOn')}
          </label>
          <input
            id="ms-date"
            type="date"
            className="input"
            value={dueOn}
            onChange={(event) => setDueOn(event.target.value)}
          />
        </div>
        <div className="field-group">
          <label className="label" htmlFor="ms-status">
            {t('ms.status')}
          </label>
          <select
            id="ms-status"
            className="input"
            value={status}
            onChange={(event) => setStatus(event.target.value as MilestoneStatus)}
          >
            {MILESTONE_STATUS_LIST.map((option) => (
              <option key={option} value={option}>
                {t(`ms.status.${option}` as MessageKey)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="ms-owner">
          {t('ms.owner')}
        </label>
        <select
          id="ms-owner"
          className="input"
          value={ownerId}
          onChange={(event) => setOwnerId(event.target.value)}
        >
          <option value="">{t('init.noOwner')}</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label className="label" htmlFor="ms-notes">
          {t('ms.notes')}
        </label>
        <textarea
          id="ms-notes"
          className="textarea"
          rows={5}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      <div className="field-group">
        <label className="label" htmlFor="ms-url">
          {t('ms.url')}
        </label>
        <input id="ms-url" className="input" value={url} onChange={(event) => setUrl(event.target.value)} />
      </div>
      {milestone ? null : (
        <label className="check-row">
          <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
          {t('ms.shared')}
        </label>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {t('common.error')}
        </p>
      ) : null}
    </Sheet>
  )
}
