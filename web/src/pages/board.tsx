import { useMemo, useState } from 'react'
import { agentPicture } from '../agent.js'
import type { Board, Request } from '../api.js'
import { Icon } from '../components/icons.js'
import {
  AgentAvatar,
  AgentTag,
  Avatar,
  BarSkeleton,
  Empty,
  EmptyState,
  Loading,
  PageState,
  Skeleton,
  StageGlyph,
  TypeTag,
} from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago, STAGES, type StageName, startOfDayDaysAgo } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { glyphStage, resolutionText, stagesOf, stageText } from '../stages.js'

const CELL_LIMIT = 4
const NO_GROUPING = ''

interface Lane {
  key: string
  label: string | null
  hint?: string
  requests: Request[]
}

export function BoardPage({ boardId }: { boardId: string }) {
  const { t, locale } = useI18n()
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
  if (!board) return <BoardSkeleton />

  const groupFields = board.settings.fields.filter((field) => field.kind === 'select' && field.groupable)
  const activeGroup = groupBy === undefined ? (board.settings.defaultGroupBy ?? NO_GROUPING) : groupBy
  const groupField = groupFields.find((field) => field.key === activeGroup)
  const all = requests.data ?? []
  const ready = requests.data !== undefined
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
  const stages = stagesOf(board)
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
        {board.restricted ? (
          <span className="tag">
            <Icon name="lock" size={12} />
            {t(board.canManage ? 'board.restricted' : 'board.onlyYours')}
          </span>
        ) : null}
        {board.settings.agent?.enabled ? (
          <span className="agent-badge" title={t('board.agent')}>
            <AgentAvatar imageUrl={agentPicture(board)} size="sm" />
            {board.settings.agent.name}
            <AgentTag />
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
        {board.canManage ? (
          <Link to={`/b/${encodeURIComponent(board.id)}/settings`} className="button small">
            <Icon name="gear" size={15} />
            {t('board.configure')}
          </Link>
        ) : (
          <Link to={`/b/${encodeURIComponent(board.id)}/new`} className="button small primary">
            <Icon name="plus" size={15} />
            {t('nav.new')}
          </Link>
        )}
      </div>
      <div className="subbar">
        <button
          type="button"
          className={`tab ${typeFilter === 'all' ? 'on' : ''}`}
          onClick={() => setTypeFilter('all')}
        >
          {t('board.all')}
          {ready ? <span className="count">{base.length}</span> : null}
        </button>
        {board.settings.types.map((type) => (
          <button
            key={type.key}
            type="button"
            className={`tab ${typeFilter === type.key ? 'on' : ''}`}
            onClick={() => setTypeFilter(typeFilter === type.key ? 'all' : type.key)}
          >
            {type.label}
            {ready ? (
              <span className="count">{base.filter((request) => request.type === type.key).length}</span>
            ) : null}
          </button>
        ))}
        {board.canManage ? (
          <button
            type="button"
            className={`tab ${onlyMine ? 'on' : ''}`}
            aria-pressed={onlyMine}
            onClick={() => setOnlyMine(!onlyMine)}
          >
            <Icon name="user" size={14} />
            {t('board.mine')}
          </button>
        ) : null}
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
            {stages.map((stage) => (
              <div key={stage} className="stage-head" title={stageText(board, stage, t)}>
                <StageGlyph stage={glyphStage(board, stage)} />
                <span className="stage-name">{stageText(board, stage, t)}</span>
                {ready ? (
                  <span className="count">
                    {stage === 'done' ? t('board.doneWeek', { n: stageCount(stage) }) : stageCount(stage)}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
          {requests.loading && !requests.data ? (
            <Loading>
              <GridSkeleton />
            </Loading>
          ) : null}
          {requests.error && !requests.data ? <PageState loading={false} error={requests.error} /> : null}
          {requests.data && all.length === 0 ? (
            <div className="board-empty">
              <EmptyState
                icon="hexagon"
                title={t(board.canManage ? 'board.emptyTitle' : 'board.emptyYours', { board: board.name })}
                actions={
                  <>
                    <Link to={`/new?board=${encodeURIComponent(board.id)}`} className="button small primary">
                      <Icon name="plus" size={15} />
                      {t('nav.new')}
                    </Link>
                    {board.canManage ? (
                      <Link to={`/b/${encodeURIComponent(board.id)}/settings`} className="button small">
                        <Icon name="gear" size={15} />
                        {t('board.emptyConfigure')}
                      </Link>
                    ) : null}
                  </>
                }
              >
                {board.canManage
                  ? t('board.emptyText', {
                      sources: intakeSources(board, t, locale),
                      stage: stageText(board, 'new', t),
                    })
                  : board.description}
              </EmptyState>
            </div>
          ) : null}
          {requests.data && all.length > 0 && visible.length === 0 ? (
            <div className="board-empty">
              <EmptyState
                compact
                icon="search"
                title={t('board.emptyFiltered')}
                actions={
                  <button
                    type="button"
                    className="button small"
                    onClick={() => {
                      setTypeFilter('all')
                      setOnlyMine(false)
                      setQuery('')
                    }}
                  >
                    {t('board.clearFilters')}
                  </button>
                }
              />
            </div>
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
                    {stages.map((stage) => {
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

function intakeSources(board: Board, t: (key: MessageKey) => string, locale: string): string {
  const inputs = board.settings.inputs
  const keys: MessageKey[] = []
  if (inputs.slackChannelId) keys.push('source.channel')
  if (inputs.slackDirectMessages) keys.push('source.dm')
  if (inputs.form !== false) keys.push('source.form')
  keys.push('source.api')
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(keys.map((key) => t(key)))
}

const SKELETON_COLUMNS = [['a1', 'a2', 'a3'], ['b1', 'b2'], ['c1', 'c2'], ['d1'], ['e1', 'e2']]

function GridSkeleton() {
  return (
    <div className="lane" aria-hidden="true">
      {SKELETON_COLUMNS.map((cards, column) => (
        <div className={`cell ${column === SKELETON_COLUMNS.length - 1 ? 'done' : ''}`} key={STAGES[column]}>
          {cards.map((key, index) => (
            <div className="card skeleton-card" key={key}>
              <div className="card-top">
                <Skeleton width={50} />
                <Skeleton width={56} height={20} />
              </div>
              <Skeleton width={`${90 - (((column + 1) * (index + 2) * 7) % 30)}%`} height={13} />
              <Skeleton width="48%" height={13} />
              <div className="card-foot">
                <Skeleton width={72} height={10} />
                <span className="spacer" />
                <Skeleton width={26} height={10} />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function BoardSkeleton() {
  return (
    <Loading className="fill">
      <BarSkeleton />
      <div className="subbar" aria-hidden="true">
        {[44, 52, 64, 48].map((width) => (
          <span className="tab" key={width}>
            <Skeleton width={width} />
          </span>
        ))}
      </div>
      <div className="board-scroll">
        <div className="board-grid">
          <div className="stage-heads" aria-hidden="true">
            {STAGES.map((stage) => (
              <div key={stage} className="stage-head">
                <Skeleton width={14} height={16} />
                <Skeleton width={84} />
              </div>
            ))}
          </div>
          <GridSkeleton />
        </div>
      </div>
    </Loading>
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
      <div className="signal agent">
        <AgentAvatar imageUrl={agentPicture(board)} size="xs" />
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
        {resolutionText(board, request.resolution ?? 'resolved', t)}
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
      </div>
      <div className="card-title">{request.title}</div>
      {signal}
      <div className="card-foot">
        {origin}
        <span className="spacer" />
        {ago(request.updatedAt)}
        {owner ? (
          <span className="card-owner" title={owner.name}>
            <Avatar person={owner} size="sm" />
          </span>
        ) : null}
      </div>
    </Link>
  )
}
