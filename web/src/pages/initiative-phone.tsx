import { type ReactNode, useRef, useState } from 'react'
import type { Initiative, InitiativeDetail, InitiativeTask, InitiativeWithCounts, Milestone } from '../api.js'
import { Bar } from '../components/bar.js'
import { Icon } from '../components/icons.js'
import { Pager } from '../components/pager.js'
import { Popover } from '../components/popover.js'
import { TypeDot } from '../components/property.js'
import { MilestoneDot, TaskCard, type TaskView } from '../components/task-card.js'
import { Avatar } from '../components/ui.js'
import { useAppData } from '../data.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { useRouter } from '../router.js'
import { longDate, mondayOf, NO_WEEK, shortDate, today, weeksBetween } from '../weeks.js'
import type { TaskRow } from './initiatives.js'

const keptOffsets = new Map<string, Map<string, number>>()

function BarMenu({
  label,
  trigger,
  className,
  children,
}: {
  label: string
  trigger: ReactNode
  className: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open ? (
        <Popover anchor={anchor} label={label} className="menu" onClose={() => setOpen(false)}>
          {children(() => setOpen(false))}
        </Popover>
      ) : null}
    </>
  )
}

export function InitiativeBar({
  initiative,
  initiatives,
  view,
  onView,
  onAbout,
  onNewInitiative,
  onNewTask,
}: {
  initiative: Initiative
  initiatives: InitiativeWithCounts[]
  view: TaskView
  onView: (view: TaskView) => void
  onAbout: () => void
  onNewInitiative: () => void
  onNewTask: () => void
}) {
  const { t } = useI18n()
  const { navigate } = useRouter()
  return (
    <Bar>
      <BarMenu
        label={`${t('nav.initiatives')}: ${initiative.name}`}
        className="bar-picker"
        trigger={
          <>
            <b>{initiative.name}</b>
            <Icon name="caret-down" size={14} />
          </>
        }
      >
        {(close) => (
          <>
            {initiatives.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                className="menu-item"
                aria-current={candidate.id === initiative.id ? 'page' : undefined}
                onClick={() => {
                  close()
                  if (candidate.id !== initiative.id)
                    navigate(`/initiatives/${encodeURIComponent(candidate.id)}`)
                }}
              >
                <span className="option-name">{candidate.name}</span>
                <span className="count">{candidate.openCount}</span>
                {candidate.id === initiative.id ? <Icon name="check" size={16} /> : null}
              </button>
            ))}
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                onNewInitiative()
              }}
            >
              <Icon name="plus" size={18} />
              {t('init.new')}
            </button>
          </>
        )}
      </BarMenu>
      {initiative.status === 'archived' ? <span className="tag">{t('init.status.archived')}</span> : null}
      <span className="spacer" />
      <BarMenu
        label={t('board.options')}
        className="icon-button bar-options"
        trigger={<Icon name="sliders" size={20} />}
      >
        {(close) => (
          <>
            <div className="menu-group">
              <div className="menu-label" id="initiative-view">
                {t('init.view')}
              </div>
              <fieldset className="segmented wide" aria-labelledby="initiative-view">
                {(['person', 'stream'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={view === option ? 'on' : ''}
                    aria-pressed={view === option}
                    onClick={() => {
                      onView(option)
                      close()
                    }}
                  >
                    <Icon name={option === 'person' ? 'user' : 'rows'} size={16} />
                    {t(option === 'person' ? 'init.byPerson' : 'init.byStream')}
                  </button>
                ))}
              </fieldset>
            </div>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                onAbout()
              }}
            >
              <Icon name="text" size={18} />
              {t('init.about')}
            </button>
          </>
        )}
      </BarMenu>
      <button type="button" className="bar-create" aria-label={t('init.newTask')} onClick={onNewTask}>
        <Icon name="plus" size={18} />
      </button>
    </Bar>
  )
}

export function WeekPager({
  detail,
  rows,
  rowOf,
  view,
  week: picked,
  onWeek,
  onMilestone,
}: {
  detail: InitiativeDetail
  rows: TaskRow[]
  rowOf: (task: InitiativeTask) => string
  view: TaskView
  week?: string
  onWeek: (week: string) => void
  onMilestone: (milestone: Milestone) => void
}) {
  const { t, locale } = useI18n()
  const { personById } = useAppData()
  const { initiative, tasks, streams, milestones } = detail
  const offsets = keptOffsets.get(initiative.id) ?? new Map<string, number>()
  keptOffsets.set(initiative.id, offsets)
  const streamById = new Map(streams.map((stream) => [stream.id, stream]))
  const current = mondayOf(today())

  const weeks = [
    ...new Set([
      ...weeksBetween(initiative.startsOn, initiative.endsOn),
      ...tasks.flatMap((task) => (task.week ? [task.week] : [])),
      ...milestones.map((milestone) => mondayOf(milestone.dueOn)),
    ]),
  ].sort()
  const columns = tasks.some((task) => !task.week) ? [...weeks, NO_WEEK] : weeks
  const busy = weeks.filter((week) => tasks.some((task) => task.week === week))
  const nearest = weeks.includes(current)
    ? current
    : (busy.find((week) => week > current) ??
      busy[busy.length - 1] ??
      (tasks.length > 0 ? NO_WEEK : weeks.find((week) => week > current)) ??
      weeks[weeks.length - 1] ??
      NO_WEEK)
  const active = picked && columns.includes(picked) ? picked : nearest

  const pages = columns.map((column) => {
    const inWeek = tasks
      .filter((task) => (column === NO_WEEK ? !task.week : task.week === column))
      .sort((a, b) => a.position - b.position || a.number - b.number)
    const groups = rows
      .map((row) => ({ row, items: inWeek.filter((task) => rowOf(task) === row.key) }))
      .filter((group) => group.items.length > 0)
    const due = milestones.filter((milestone) => column !== NO_WEEK && mondayOf(milestone.dueOn) === column)
    const free =
      column === NO_WEEK || inWeek.length === 0
        ? []
        : rows.filter((row) => row.person && !inWeek.some((task) => rowOf(task) === row.key))
    const name =
      column === NO_WEEK
        ? t('init.noWeek')
        : column === current
          ? t('init.thisWeek')
          : shortDate(column, locale)
    return {
      key: column,
      text: `${column === NO_WEEK ? '' : `${longDate(column, locale)}, `}${
        column === NO_WEEK || column === current ? `${name}, ` : ''
      }${inWeek.length}`,
      tab: (
        <>
          <span className="week-name">{name}</span>
          <span className="count">{inWeek.length}</span>
        </>
      ),
      content: (
        <>
          {due.length > 0 ? (
            <div className="week-milestones">
              {due.map((milestone) => (
                <button
                  key={milestone.id}
                  type="button"
                  className="milestone-chip"
                  onClick={() => onMilestone(milestone)}
                >
                  <span className="milestone-title">
                    <MilestoneDot status={milestone.status} />
                    {milestone.title}
                  </span>
                  <small>
                    {shortDate(milestone.dueOn, locale)} · {t(`ms.status.${milestone.status}` as MessageKey)}
                  </small>
                </button>
              ))}
            </div>
          ) : null}
          {inWeek.length === 0 ? (
            <div className="stage-empty">
              <Icon name="calendar" size={20} />
              {tasks.length === 0 ? t('init.emptyGrid') : t('init.emptyWeek')}
            </div>
          ) : null}
          {groups.map(({ row, items }) => (
            <section key={row.key || 'nobody'} aria-label={row.label}>
              <div className="lane-head">
                {row.person ? <Avatar person={row.person} size="sm" /> : null}
                {row.color ? <TypeDot color={row.color} /> : null}
                <span className="option-name">{row.label}</span>
                <span className="count">{items.length}</span>
              </div>
              <div className="stage-cards">
                {items.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    stream={task.streamId ? streamById.get(task.streamId) : undefined}
                    owner={personById(task.ownerId)}
                    view={view}
                  />
                ))}
              </div>
            </section>
          ))}
          {free.length > 0 ? (
            <div className="week-free">
              <div className="label">{t('init.freePeople')}</div>
              <div className="fact">
                {free.map((row) => (
                  <span className="person" key={row.key}>
                    <Avatar person={row.person} size="sm" />
                    {row.label}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ),
    }
  })

  return <Pager label={t('task.week')} pages={pages} active={active} onChange={onWeek} offsets={offsets} />
}
