import { useMemo, useState } from 'react'
import type { Request } from '../api.js'
import { Icon } from '../components/icons.js'
import { Avatar, Empty, PageState, StageGlyph, TypeTag } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, STAGES, type StageName, startOfDayDaysAgo } from '../format.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Link } from '../router.js'

const CELL_LIMIT = 4
const NO_GROUPING = ''

interface Lane {
  key: string
  label: string | null
  hint?: string
  requests: Request[]
}

export function BoardPage({ boardId }: { boardId: string }) {
  const { t } = useI18n()
  const { boards, me, personById } = useAppData()
  const board = boards?.boards.find((candidate) => candidate.id === boardId)
  const since = useMemo(() => startOfDayDaysAgo(7), [])
  const requests = useApi<Request[]>(
    `/requests?board=${encodeURIComponent(boardId)}&closedSince=${encodeURIComponent(since)}`,
    15000,
  )
  const [typeFilter, setTypeFilter] = useState('all')
  const [onlyMine, setOnlyMine] = useState(false)
  const [query, setQuery] = useState('')
  const [groupBy, setGroupBy] = useState<string | undefined>(undefined)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [expanded, setExpanded] = useState<string[]>([])

  if (boards && !board) return <Empty>{t('board.notFound')}</Empty>
  if (!board) return <PageState loading={true} />

  const groupFields = board.settings.fields.filter((field) => field.kind === 'select' && field.groupable)
  const activeGroup = groupBy === undefined ? (board.settings.defaultGroupBy ?? NO_GROUPING) : groupBy
  const groupField = groupFields.find((field) => field.key === activeGroup)
  const all = requests.data ?? []
  const needle = query.trim().toLowerCase()

  const matchesBase = (request: Request) =>
    (!onlyMine || request.ownerId === me.id || request.requesterId === me.id) &&
    (!needle ||
      [request.title, request.summary, request.id].some((value) => value.toLowerCase().includes(needle)))
  const base = all.filter(matchesBase)
  const visible = base.filter((request) => typeFilter === 'all' || request.type === typeFilter)

  const stageCount = (stage: StageName) => visible.filter((request) => request.stage === stage).length

  const lanes: Lane[] = []
  if (!groupField) {
    lanes.push({ key: '__all', label: null, requests: visible })
  } else {
    const known = new Set(groupField.options?.map((option) => option.value))
    for (const option of groupField.options ?? []) {
      lanes.push({
        key: option.value,
        label: option.label,
        requests: visible.filter((request) => request.fields[groupField.key] === option.value),
      })
    }
    lanes.push({
      key: '__none',
      label: t('board.noValue', { field: groupField.label.toLowerCase() }),
      hint: board.settings.agent?.enabled ? t('board.noValueHint') : t('board.noValuePlain'),
      requests: visible.filter((request) => !known.has(request.fields[groupField.key] ?? '')),
    })
  }
  const shownLanes = lanes.filter((lane) => lane.requests.length > 0)
  const rotation = board.settings.rotation
    .map((member) => personById(member.personId))
    .filter((person): person is NonNullable<typeof person> => Boolean(person))

  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

  return (
    <>
      <div className="bar">
        <div className="crumb">
          {t('board.crumb')}
          <Icon name="caret-right" size={12} />
          <b>{board.name}</b>
        </div>
        {board.settings.agent?.enabled ? (
          <span className="agent-badge" title={t('board.agent')}>
            <span className="avatar agent-avatar" aria-hidden="true">
              {board.settings.agent.name.charAt(0).toUpperCase() || 'A'}
            </span>
            {board.settings.agent.name}
            <span className="status-dot" />
          </span>
        ) : null}
        <span className="spacer" />
        {rotation.length > 0 ? (
          <span className="rotation">
            {t('board.rotation')}
            <span className="stack">
              {rotation.slice(0, 5).map((person) => (
                <span key={person.id} title={person.name}>
                  <Avatar person={person} size="sm" />
                </span>
              ))}
            </span>
          </span>
        ) : null}
        <label className="search">
          <Icon name="search" size={15} />
          <input
            id="board-search"
            type="search"
            placeholder={t('board.search')}
            aria-label={t('board.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd>/</kbd>
        </label>
        <Link to={`/b/${encodeURIComponent(board.id)}/settings`} className="button small">
          <Icon name="gear" size={15} />
          {t('board.configure')}
        </Link>
      </div>
      <div className="subbar">
        <button
          type="button"
          className={`tab ${typeFilter === 'all' ? 'on' : ''}`}
          onClick={() => setTypeFilter('all')}
        >
          {t('board.all')}
          <span className="count">{base.length}</span>
        </button>
        {board.settings.types.map((type) => (
          <button
            key={type.key}
            type="button"
            className={`tab ${typeFilter === type.key ? 'on' : ''}`}
            onClick={() => setTypeFilter(typeFilter === type.key ? 'all' : type.key)}
          >
            {type.label}
            <span className="count">{base.filter((request) => request.type === type.key).length}</span>
          </button>
        ))}
        <button
          type="button"
          className={`tab ${onlyMine ? 'on' : ''}`}
          aria-pressed={onlyMine}
          onClick={() => setOnlyMine(!onlyMine)}
        >
          <Icon name="user" size={14} />
          {t('board.mine')}
        </button>
        <span className="spacer" />
        {groupFields.length > 0 ? (
          <label className="group-by">
            <Icon name="rows" size={14} />
            {t('board.groupBy')}
            <select value={activeGroup} onChange={(event) => setGroupBy(event.target.value)}>
              <option value={NO_GROUPING}>{t('board.noGrouping')}</option>
              {groupFields.map((field) => (
                <option key={field.key} value={field.key}>
                  {field.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="board-scroll">
        <div className="board-grid">
          <div className="stage-heads">
            {STAGES.map((stage) => (
              <div key={stage} className="stage-head">
                <StageGlyph stage={stage} />
                {t(`stage.${stage}`)}
                <span className="count">
                  {stage === 'done' ? t('board.doneWeek', { n: stageCount(stage) }) : stageCount(stage)}
                </span>
              </div>
            ))}
          </div>
          {requests.loading && !requests.data ? <PageState loading={true} /> : null}
          {requests.error && !requests.data ? <PageState loading={false} error={requests.error} /> : null}
          {requests.data && visible.length === 0 ? (
            <Empty>{all.length === 0 ? t('board.empty') : t('board.emptyFiltered')}</Empty>
          ) : null}
          {shownLanes.map((lane) => {
            const isCollapsed = collapsed.includes(lane.key)
            return (
              <section key={lane.key}>
                {lane.label !== null ? (
                  <button
                    type="button"
                    className="lane-head"
                    aria-expanded={!isCollapsed}
                    aria-label={`${isCollapsed ? t('board.expand') : t('board.collapse')}: ${lane.label}`}
                    onClick={() => setCollapsed(toggle(collapsed, lane.key))}
                  >
                    <Icon name={isCollapsed ? 'caret-right' : 'caret-down'} size={12} />
                    {lane.label}
                    <span className="count">{lane.requests.length}</span>
                    {lane.hint ? <span className="hint">{lane.hint}</span> : null}
                  </button>
                ) : null}
                {isCollapsed ? null : (
                  <div className="lane">
                    {STAGES.map((stage) => {
                      const cards = lane.requests.filter((request) => request.stage === stage)
                      const cellKey = `${lane.key}:${stage}`
                      const open = expanded.includes(cellKey)
                      const shown = open ? cards : cards.slice(0, CELL_LIMIT)
                      return (
                        <div key={stage} className={`cell ${stage === 'done' ? 'done' : ''}`}>
                          {shown.map((request) => (
                            <Card key={request.id} request={request} />
                          ))}
                          {cards.length > CELL_LIMIT ? (
                            <button
                              type="button"
                              className="more"
                              onClick={() => setExpanded(toggle(expanded, cellKey))}
                            >
                              {open ? t('board.collapse') : t('card.more', { n: cards.length - CELL_LIMIT })}
                            </button>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </div>
    </>
  )
}

function Card({ request }: { request: Request }) {
  const { t } = useI18n()
  const { boards, personById } = useAppData()
  const board = boards?.boards.find((candidate) => candidate.id === request.boardId)
  const type = board?.settings.types.find((candidate) => candidate.key === request.type)
  const owner = personById(request.ownerId)
  const done = request.stage === 'done'

  let signal = null
  if (!done && request.lastVoice === 'agent') {
    signal = (
      <div className="signal">
        <span className="status-dot" />
        {t('card.agentReplied')}
      </div>
    )
  } else if (!done && request.lastVoice === 'team' && request.lastVoiceAt) {
    signal = (
      <div className="signal">
        <Icon name="chat" size={13} />
        {t('card.teamReplied', { ago: ago(request.lastVoiceAt) })}
      </div>
    )
  }

  let origin = null
  if (done) {
    origin = (
      <>
        <Icon name="check-circle" size={13} />
        {t(`resolution.${request.resolution ?? 'resolved'}`)}
      </>
    )
  } else if (request.movedFrom) {
    origin = (
      <>
        <Icon name="bend-down-right" size={13} />
        {t('card.from', { id: request.movedFrom })}
      </>
    )
  } else if (request.slack?.source === 'dm') {
    origin = (
      <>
        <Icon name="chat" size={13} />
        {t('card.dm')}
      </>
    )
  } else if (request.slack) {
    origin = (
      <>
        <Icon name="slack" size={13} />
        {t('card.slackChannel')}
      </>
    )
  } else {
    origin = (
      <>
        <Icon name="file" size={13} />
        {t('card.form')}
      </>
    )
  }

  return (
    <Link to={`/r/${encodeURIComponent(request.id)}`} className="card">
      <div className="card-top">
        <span className="code">{request.id}</span>
        {type ? <TypeTag color={type.color} label={type.label} /> : null}
        <span className="spacer" />
        {owner ? (
          <span title={owner.name}>
            <Avatar person={owner} size="sm" />
          </span>
        ) : null}
      </div>
      <div className="card-title">{request.title}</div>
      {signal}
      <div className="card-foot">
        {origin}
        <span className="spacer" />
        {ago(request.updatedAt)}
      </div>
    </Link>
  )
}
