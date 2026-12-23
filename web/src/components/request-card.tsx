import { agentPicture } from '../agent.js'
import type { Request } from '../api.js'
import { useAppData } from '../data.js'
import { ago } from '../format.js'
import { useI18n } from '../i18n.js'
import { Link } from '../router.js'
import { resolutionText } from '../stages.js'
import { Icon } from './icons.js'
import { AgentAvatar, Avatar, TypeTag } from './ui.js'

export function RequestCard({ request }: { request: Request }) {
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
