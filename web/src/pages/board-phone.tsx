import type { ReactNode } from 'react'
import { agentPicture } from '../agent.js'
import type { BoardView, PublicPerson, Request } from '../api.js'
import { Icon } from '../components/icons.js'
import { Pager } from '../components/pager.js'
import { RequestCard } from '../components/request-card.js'
import {
  AgentAvatar,
  AgentTag,
  Avatar,
  Loading,
  Sheet,
  Skeleton,
  StageGlyph,
  Toggle,
} from '../components/ui.js'
import type { StageName } from '../format.js'
import { useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { glyphStage, stagesOf, stageText } from '../stages.js'
import type { Lane } from './board.js'

export function StagePager({
  board,
  lanes,
  stage,
  onStage,
  collapsed,
  onToggleLane,
  offsets,
}: {
  board: BoardView
  lanes: Lane[]
  stage: StageName
  onStage: (stage: StageName) => void
  collapsed: string[]
  onToggleLane: (key: string) => void
  offsets: Map<string, number>
}) {
  const { t } = useI18n()
  const pages = stagesOf(board).map((key) => {
    const name = stageText(board, key, t)
    const groups = lanes
      .map((lane) => ({ lane, cards: lane.requests.filter((request) => request.stage === key) }))
      .filter((group) => group.cards.length > 0)
    const count = groups.reduce((total, group) => total + group.cards.length, 0)
    return {
      key,
      text: `${name}, ${key === 'done' ? t('board.doneWeek', { n: count }) : count}`,
      tab: (
        <>
          <StageGlyph stage={glyphStage(board, key)} />
          <span className="stage-name">{name}</span>
          <span className="count">{count}</span>
        </>
      ),
      content:
        groups.length === 0 ? (
          <div className="stage-empty">
            <StageGlyph stage={glyphStage(board, key)} />
            {t('board.emptyStage', { stage: name })}
          </div>
        ) : (
          groups.map(({ lane, cards }) => (
            <LaneSection
              key={lane.key}
              lane={lane}
              cards={cards}
              collapsed={collapsed.includes(lane.key)}
              onToggle={() => onToggleLane(lane.key)}
            />
          ))
        ),
    }
  })
  return (
    <Pager
      label={t('board.stages')}
      pages={pages}
      active={stage}
      onChange={(key) => onStage(key as StageName)}
      offsets={offsets}
    />
  )
}

function LaneSection({
  lane,
  cards,
  collapsed,
  onToggle,
}: {
  lane: Lane
  cards: Request[]
  collapsed: boolean
  onToggle: () => void
}) {
  const { t } = useI18n()
  return (
    <section>
      {lane.label !== null ? (
        <button
          type="button"
          className="lane-head"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? t('board.expand') : t('board.collapse')}: ${lane.label}`}
          onClick={onToggle}
        >
          <Icon name={collapsed ? 'caret-right' : 'caret-down'} size={14} />
          {lane.label}
          <span className="count">{cards.length}</span>
        </button>
      ) : null}
      {collapsed ? null : (
        <div className="stage-cards">
          {cards.map((request) => (
            <RequestCard key={request.id} request={request} />
          ))}
        </div>
      )}
    </section>
  )
}

export function StagePagerSkeleton() {
  return (
    <Loading className="pager">
      <div className="pager-tabs" aria-hidden="true">
        {[64, 112, 84, 96].map((width) => (
          <span className="pager-tab" key={width}>
            <Skeleton width={width} height={14} />
          </span>
        ))}
      </div>
      <div className="stage-cards" aria-hidden="true">
        {['c1', 'c2', 'c3', 'c4', 'c5'].map((key, index) => (
          <div className="card skeleton-card" key={key}>
            <Skeleton width={120} height={16} />
            <Skeleton width={`${92 - ((index * 17) % 30)}%`} height={16} />
            <Skeleton width="46%" />
          </div>
        ))}
      </div>
    </Loading>
  )
}

interface Choice {
  key: string
  label: string
  count?: number
}

function Choices({
  label,
  choices,
  value,
  onChange,
}: {
  label: string
  choices: Choice[]
  value: string
  onChange: (key: string) => void
}) {
  return (
    <fieldset className="field-group">
      <legend className="label">{label}</legend>
      <div className="choice-chips">
        {choices.map((choice) => (
          <button
            key={choice.key}
            type="button"
            className={`choice-chip ${choice.key === value ? 'on' : ''}`}
            aria-pressed={choice.key === value}
            onClick={() => onChange(choice.key)}
          >
            {choice.label}
            {choice.count === undefined ? null : <span className="count">{choice.count}</span>}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

export function BoardOptions({
  board,
  types,
  type,
  onType,
  onlyMine,
  onOnlyMine,
  groups,
  group,
  onGroup,
  rotation,
  shown,
  onClose,
}: {
  board: BoardView
  types: Choice[]
  type: string
  onType: (key: string) => void
  onlyMine: boolean
  onOnlyMine: (next: boolean) => void
  groups: Choice[]
  group: string
  onGroup: (key: string) => void
  rotation: PublicPerson[]
  shown: number
  onClose: () => void
}) {
  const { t, plural } = useI18n()
  const agent = board.settings.agent?.enabled ? board.settings.agent : undefined
  return (
    <Sheet
      title={board.name}
      onClose={onClose}
      footer={
        <button type="button" className="button primary" onClick={onClose}>
          {plural('board.show', shown)}
        </button>
      }
    >
      {types.length > 1 ? (
        <Choices label={t('board.type')} choices={types} value={type} onChange={onType} />
      ) : null}
      {board.canManage ? (
        <div className="option-row">
          {t('board.onlyMine')}
          <Toggle checked={onlyMine} label={t('board.onlyMine')} onChange={onOnlyMine} />
        </div>
      ) : null}
      {groups.length > 1 ? (
        <Choices label={t('board.groupBy')} choices={groups} value={group} onChange={onGroup} />
      ) : null}
      {agent ? (
        <Fact label={t('board.agent')}>
          <AgentAvatar imageUrl={agentPicture(board)} size="sm" />
          {agent.name}
          <AgentTag />
        </Fact>
      ) : null}
      {rotation.length > 0 ? (
        <Fact label={t('board.rotation')}>
          {rotation.map((person) => (
            <span className="person" key={person.id}>
              <Avatar person={person} size="sm" />
              {person.name}
            </span>
          ))}
        </Fact>
      ) : null}
      {board.canManage ? (
        <Link to={`/b/${encodeURIComponent(board.id)}/settings`} className="button">
          <Icon name="gear" size={16} />
          {t('board.configure')}
        </Link>
      ) : null}
    </Sheet>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field-group">
      <div className="label">{label}</div>
      <div className="fact">{children}</div>
    </div>
  )
}
