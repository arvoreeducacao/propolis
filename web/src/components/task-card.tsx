import type { InitiativeTask, MilestoneStatus, PublicPerson, Stream, TaskStatus } from '../api.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { Icon } from './icons.js'
import { Avatar, TypeTag } from './ui.js'

export type TaskView = 'person' | 'stream'

export function taskPath(initiativeId: string, number: number): string {
  return `/initiatives/${encodeURIComponent(initiativeId)}/t/${number}`
}

export function TaskGlyph({ status }: { status: TaskStatus }) {
  if (status === 'blocked')
    return (
      <span className="task-glyph blocked" aria-hidden="true">
        <Icon name="warning" size={12} />
      </span>
    )
  const level = status === 'done' ? 's5' : status === 'doing' ? 's3' : 's1'
  return <span className={`glyph ${level}`} aria-hidden="true" />
}

export function MilestoneDot({ status }: { status: MilestoneStatus }) {
  return <span className={`milestone-dot ${status}`} aria-hidden="true" />
}

export function TaskCard({
  task,
  stream,
  owner,
  view,
}: {
  task: InitiativeTask
  stream?: Stream
  owner?: PublicPerson
  view: TaskView
}) {
  const { t, plural } = useI18n()
  return (
    <Link to={taskPath(task.initiativeId, task.number)} className={`card roadmap-card ${task.status}`}>
      <div className="card-title">{task.title}</div>
      <div className="card-foot">
        {view === 'person' && stream ? <TypeTag color={stream.color} label={stream.name} /> : null}
        {view === 'stream' ? (
          owner ? (
            <span className="card-person">
              <Avatar person={owner} size="sm" />
              <span className="tag-label">{owner.name}</span>
            </span>
          ) : (
            <span className="muted">{t('init.noOwner')}</span>
          )
        ) : null}
        <span className="spacer" />
        {task.requestIds.length > 0 ? <span>{plural('init.requests', task.requestIds.length)}</span> : null}
        <span className={`task-state ${task.status}`} title={t(`task.status.${task.status}` as MessageKey)}>
          <TaskGlyph status={task.status} />
          <span className={task.status === 'blocked' || task.status === 'done' ? undefined : 'phone-only'}>
            {t(`task.status.${task.status}` as MessageKey)}
          </span>
        </span>
      </div>
    </Link>
  )
}
