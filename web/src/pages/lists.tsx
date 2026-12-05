import { useState } from 'react'
import type { Request } from '../api.js'
import { Icon } from '../components/icons.js'
import { Avatar, Empty, PageState, StageGlyph, TypeTag } from '../components/ui.js'
import { useAppData } from '../data.js'
import { ago } from '../format.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Link } from '../router.js'

function RequestRows({ requests }: { requests: Request[] }) {
  const { t } = useI18n()
  const { boards, personById } = useAppData()
  if (requests.length === 0) return <Empty>{t('common.empty')}</Empty>
  return (
    <div className="list">
      {requests.map((request) => {
        const board = boards?.boards.find((candidate) => candidate.id === request.boardId)
        const type = board?.settings.types.find((candidate) => candidate.key === request.type)
        const owner = personById(request.ownerId)
        return (
          <Link key={request.id} to={`/r/${encodeURIComponent(request.id)}`} className="request-row">
            <StageGlyph stage={request.stage} />
            <span className="code">{request.id}</span>
            <span className="request-row-title">{request.title}</span>
            {type ? <TypeTag color={type.color} label={type.label} /> : null}
            <span className="muted">{board?.name}</span>
            <span className="request-row-owner">{owner ? <Avatar person={owner} size="sm" /> : null}</span>
            <span className="muted">{ago(request.updatedAt)}</span>
          </Link>
        )
      })}
    </div>
  )
}

export function MinePage() {
  const { t } = useI18n()
  const assigned = useApi<Request[]>('/requests?owner=me&open=true', 15000)
  const asked = useApi<Request[]>('/requests?requester=me&open=true', 15000)
  return (
    <>
      <div className="bar">
        <div className="crumb">
          <b>{t('nav.mine')}</b>
        </div>
      </div>
      <div className="page">
        <h2 className="section-title">{t('list.assigned')}</h2>
        {assigned.data ? (
          <RequestRows requests={assigned.data} />
        ) : (
          <PageState loading={assigned.loading} error={assigned.error} />
        )}
        <h2 className="section-title">{t('list.asked')}</h2>
        {asked.data ? (
          <RequestRows requests={asked.data} />
        ) : (
          <PageState loading={asked.loading} error={asked.error} />
        )}
      </div>
    </>
  )
}

export function ArchivePage() {
  const { t } = useI18n()
  const closed = useApi<Request[]>('/requests?open=false', 30000)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const rows = (closed.data ?? []).filter(
    (request) =>
      !needle ||
      [request.title, request.summary, request.id].some((value) => value.toLowerCase().includes(needle)),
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
          <RequestRows requests={rows} />
        ) : (
          <PageState loading={closed.loading} error={closed.error} />
        )}
      </div>
    </>
  )
}
