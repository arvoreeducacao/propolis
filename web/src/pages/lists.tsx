import { type ReactNode, useEffect, useState } from 'react'
import { agentPicture } from '../agent.js'
import type { BoardWithCount, Request } from '../api.js'
import { Icon, type IconName } from '../components/icons.js'
import { AgentAvatar, Avatar, EmptyState, PageState, StageGlyph, TypeTag } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { glyphStage, stageText } from '../stages.js'

function RequestRows({ requests, empty }: { requests: Request[]; empty: ReactNode }) {
  const { boards, personById } = useAppData()
  if (requests.length === 0) return <>{empty}</>
  return (
    <div className="list">
      {requests.map((request) => {
        const board = boards?.boards.find((candidate) => candidate.id === request.boardId)
        const type = board?.settings.types.find((candidate) => candidate.key === request.type)
        const owner = personById(request.ownerId)
        return (
          <Link key={request.id} to={`/r/${encodeURIComponent(request.id)}`} className="request-row">
            <StageGlyph stage={glyphStage(board, request.stage)} />
            <span className="code">{request.id}</span>
            <span className="request-row-title">{request.title}</span>
            {type ? <TypeTag color={type.color} label={type.label} /> : <span />}
            <span className="muted">{board?.name}</span>
            <span className="request-row-owner">{owner ? <Avatar person={owner} size="sm" /> : null}</span>
            <span className="muted">{ago(request.updatedAt)}</span>
          </Link>
        )
      })}
    </div>
  )
}

type TurnGroup = 'yours' | 'waiting' | 'agent' | 'asked'
type TurnReason = 'approval' | 'replied' | 'handoff' | 'your_reply'

interface TurnItem {
  group: TurnGroup
  reason?: TurnReason
  request: Request
  closesOn?: string
  agentSince?: string
}

type MineTurns = Record<TurnGroup, TurnItem[]>

const QUIET_GROUPS: { key: Exclude<TurnGroup, 'yours'>; title: MessageKey }[] = [
  { key: 'waiting', title: 'mine.waiting' },
  { key: 'agent', title: 'mine.agent' },
  { key: 'asked', title: 'list.asked' },
]

const DAY_MS = 86_400_000
const WEEKDAY_LIMIT = 6

function daysUntil(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number) as [number, number, number]
  const today = new Date()
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((Date.UTC(year, month - 1, day) - start) / DAY_MS)
}

function useCloseWhen() {
  const { t, locale } = useI18n()
  return (dateKey: string) => {
    const days = daysUntil(dateKey)
    const [year, month, day] = dateKey.split('-').map(Number) as [number, number, number]
    const date = new Date(year, month - 1, day)
    if (days <= 0) return { soon: true, when: t('mine.today') }
    if (days === 1) return { soon: true, when: t('mine.tomorrow') }
    if (days <= WEEKDAY_LIMIT)
      return {
        soon: false,
        when: t('mine.onWeekday', { day: date.toLocaleDateString(locale, { weekday: 'long' }) }),
      }
    return {
      soon: false,
      when: t('mine.onDate', { date: date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' }) }),
    }
  }
}

function TurnSignal({ item }: { item: TurnItem }) {
  const { t } = useI18n()
  const { boards } = useAppData()
  const closeWhen = useCloseWhen()
  if (item.reason === 'approval') return <Signal icon="check-circle" text={t('mine.approval')} tone="turn" />
  if (item.reason === 'replied') return <Signal icon="chat" text={t('mine.replied')} tone="turn" />
  if (item.reason === 'handoff') return <Signal icon="bend-down-right" text={t('mine.handoff')} tone="turn" />
  if (item.group === 'agent') {
    const board = boards?.boards.find((candidate) => candidate.id === item.request.boardId)
    const text = t('mine.agentWorking', { ago: ago(item.agentSince ?? item.request.updatedAt) })
    return (
      <span className="signal agent calm" title={text}>
        <AgentAvatar imageUrl={agentPicture(board)} size="xs" />
        <span className="signal-text">{text}</span>
      </span>
    )
  }
  if (item.closesOn) {
    const { soon, when } = closeWhen(item.closesOn)
    const text = item.reason === 'your_reply' ? t('mine.yourReply', { when }) : t('mine.closes', { when })
    return <Signal icon="hourglass" text={text} tone={soon ? 'soon' : 'calm'} />
  }
  if (item.reason === 'your_reply')
    return <Signal icon="hourglass" text={t('mine.yourReplyOpen')} tone="soon" />
  if (item.group === 'waiting') return <span />
  const stage = stageText(
    boards?.boards.find((candidate) => candidate.id === item.request.boardId),
    item.request.stage,
    t,
  )
  return (
    <span className="signal calm" title={stage}>
      <span className="signal-text">{stage}</span>
    </span>
  )
}

function Signal({ icon, text, tone }: { icon: IconName; text: string; tone: 'turn' | 'soon' | 'calm' }) {
  return (
    <span className={`signal ${tone}`} title={text}>
      <Icon name={icon} size={13} />
      <span className="signal-text">{text}</span>
    </span>
  )
}

function TurnRows({ items }: { items: TurnItem[] }) {
  const { boards, personById } = useAppData()
  return (
    <div className="list">
      {items.map((item) => {
        const { request } = item
        const board = boards?.boards.find((candidate) => candidate.id === request.boardId)
        const other = personById(item.group === 'asked' ? request.ownerId : request.requesterId)
        return (
          <Link key={request.id} to={`/r/${encodeURIComponent(request.id)}`} className="mine-row">
            <StageGlyph stage={glyphStage(board, request.stage)} />
            <span className="code">{request.id}</span>
            <span className="request-row-title">{request.title}</span>
            <TurnSignal item={item} />
            <span className="mine-row-person" title={other?.name}>
              {other ? <Avatar person={other} size="sm" /> : null}
            </span>
            <span className="when">{ago(request.updatedAt)}</span>
          </Link>
        )
      })}
    </div>
  )
}

function typeLabel(item: TurnItem, boards: BoardWithCount[] | undefined): string | undefined {
  const board = boards?.find((candidate) => candidate.id === item.request.boardId)
  return board?.settings.types.find((type) => type.key === item.request.type)?.label
}

export function MinePage() {
  const { t } = useI18n()
  const { boards } = useAppData()
  const turns = useApi<MineTurns>('/mine', 15000)
  const [typeFilter, setTypeFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<TurnGroup[]>(['agent'])
  const needle = query.trim().toLowerCase()
  const data = turns.data
  const all = data ? [...data.yours, ...data.waiting, ...data.agent, ...data.asked] : []
  const matchesQuery = (item: TurnItem) =>
    !needle ||
    [item.request.title, item.request.summary, item.request.id].some((value) =>
      value.toLowerCase().includes(needle),
    )
  const base = all.filter(matchesQuery)
  const types = [...new Set(base.map((item) => typeLabel(item, boards?.boards)).filter(Boolean))] as string[]
  const shows = (item: TurnItem) =>
    matchesQuery(item) && (typeFilter === 'all' || typeLabel(item, boards?.boards) === typeFilter)
  const pick = (group: TurnGroup) => (data ? data[group].filter(shows) : [])
  const yours = pick('yours')
  const filtered = Boolean(needle) || typeFilter !== 'all'
  const nothingMatches =
    filtered &&
    all.length > 0 &&
    QUIET_GROUPS.every((group) => pick(group.key).length === 0) &&
    yours.length === 0
  const toggle = (group: TurnGroup) =>
    setCollapsed(
      collapsed.includes(group) ? collapsed.filter((item) => item !== group) : [...collapsed, group],
    )
  return (
    <>
      <div className="bar">
        <div className="crumb">
          <b>{t('nav.mine')}</b>
        </div>
        <span className="spacer" />
        <label className="search">
          <Icon name="search" size={15} />
          <input
            type="search"
            placeholder={t('board.search')}
            aria-label={t('board.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className="subbar">
        <button
          type="button"
          className={`tab ${typeFilter === 'all' ? 'on' : ''}`}
          onClick={() => setTypeFilter('all')}
        >
          {t('board.all')}
          {data ? <span className="count">{base.length}</span> : null}
        </button>
        {types.map((type) => (
          <button
            key={type}
            type="button"
            className={`tab ${typeFilter === type ? 'on' : ''}`}
            onClick={() => setTypeFilter(typeFilter === type ? 'all' : type)}
          >
            {type}
            <span className="count">
              {base.filter((item) => typeLabel(item, boards?.boards) === type).length}
            </span>
          </button>
        ))}
      </div>
      <div className="page">
        {data ? (
          <div className="mine">
            {nothingMatches ? (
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
                      setQuery('')
                    }}
                  >
                    {t('board.clearFilters')}
                  </button>
                }
              />
            ) : (
              <>
                <section className="mine-group primary">
                  <h2 className="mine-head">
                    {t('mine.yours')}
                    {yours.length > 0 ? <span className="count">{yours.length}</span> : null}
                  </h2>
                  {yours.length > 0 ? (
                    <TurnRows items={yours} />
                  ) : (
                    <EmptyState compact icon="check-circle" title={t('mine.yoursEmpty')}>
                      {t('mine.yoursEmptyText')}
                    </EmptyState>
                  )}
                </section>
                {QUIET_GROUPS.map((group) => {
                  const items = pick(group.key)
                  if (items.length === 0) return null
                  const open = !collapsed.includes(group.key)
                  return (
                    <section key={group.key} className="mine-group quiet">
                      <h2>
                        <button
                          type="button"
                          className="mine-head"
                          aria-expanded={open}
                          onClick={() => toggle(group.key)}
                        >
                          <Icon name={open ? 'caret-down' : 'caret-right'} size={15} />
                          {t(group.title)}
                          <span className="count">{items.length}</span>
                        </button>
                      </h2>
                      {open ? <TurnRows items={items} /> : null}
                    </section>
                  )
                })}
              </>
            )}
          </div>
        ) : (
          <PageState loading={turns.loading} error={turns.error} />
        )}
      </div>
    </>
  )
}

function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function ArchivePage() {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const needle = useDebounced(query.trim(), 250)
  const closed = useApi<Request[]>(
    `/requests?open=false${needle ? `&q=${encodeURIComponent(needle)}` : ''}`,
    needle ? 0 : 30000,
  )
  const empty = needle ? (
    <EmptyState
      icon="search"
      title={t('list.searchEmpty', { query: needle })}
      actions={
        <button type="button" className="button small" onClick={() => setQuery('')}>
          {t('list.clearSearch')}
        </button>
      }
    >
      {t('list.searchEmptyText')}
    </EmptyState>
  ) : (
    <EmptyState icon="archive" title={t('list.archiveEmpty')}>
      {t('list.archiveEmptyText')}
    </EmptyState>
  )
  return (
    <>
      <div className="bar">
        <div className="crumb">
          <b>{t('nav.archive')}</b>
          <span className="muted">{t('list.archiveHint')}</span>
        </div>
        <span className="spacer" />
        <label className="search">
          <Icon name="search" size={15} />
          <input
            type="search"
            aria-label={t('list.search')}
            placeholder={t('list.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className="page">
        {closed.data ? (
          <RequestRows requests={closed.data} empty={empty} />
        ) : (
          <PageState loading={closed.loading} error={closed.error} />
        )}
      </div>
    </>
  )
}
