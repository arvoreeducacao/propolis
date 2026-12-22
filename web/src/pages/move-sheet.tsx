import { useState } from 'react'
import { api, type BoardWithCount, type Request } from '../api.js'
import { agentPicture } from '../agent.js'
import { AgentAvatar, Sheet } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useI18n } from '../i18n.js'
import { useRouter } from '../router.js'

export function MoveSheet({ request, onClose }: { request: Request; onClose: () => void }) {
  const { t } = useI18n()
  const { boards, reloadBoards } = useAppData()
  const { navigate } = useRouter()
  const options: BoardWithCount[] = (boards?.boards ?? []).filter(
    (board) => board.canManage && board.id !== request.boardId,
  )
  const leavesRestricted = boards?.boards.some((board) => board.id === request.boardId && board.restricted)
  const [target, setTarget] = useState(options[0]?.id ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const targetBoard = options.find((board) => board.id === target)

  const submit = async () => {
    if (!targetBoard || busy) return
    setBusy(true)
    setFailed(false)
    try {
      const moved = await api<Request>(`/requests/${encodeURIComponent(request.id)}/move`, {
        method: 'POST',
        body: { boardId: targetBoard.id, reason: reason.trim() || undefined },
      })
      await reloadBoards()
      navigate(`/r/${encodeURIComponent(moved.id)}`)
      onClose()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  return (
    <Sheet
      title={t('move.title', { id: request.id })}
      lede={t('move.lede')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="button primary" disabled={!targetBoard || busy} onClick={submit}>
            {targetBoard ? t('move.confirm', { board: targetBoard.name }) : t('move.toBoard')}
          </button>
        </>
      }
    >
      {options.length === 0 ? (
        <p className="muted">{t('move.none')}</p>
      ) : (
        <>
          <fieldset className="field-group">
            <legend className="label">{t('move.toBoard')}</legend>
            <div className="board-options">
              {options.map((board) => (
                <label key={board.id} className={`board-option ${target === board.id ? 'on' : ''}`}>
                  <input
                    type="radio"
                    name="target-board"
                    checked={target === board.id}
                    onChange={() => setTarget(board.id)}
                  />
                  <span className="radio" />
                  <span className="board-option-name">{board.name}</span>
                  {board.settings.agent?.enabled ? (
                    <span className="board-option-agent">
                      <AgentAvatar imageUrl={agentPicture(board)} size="xs" />
                      {board.settings.agent.name}
                    </span>
                  ) : (
                    <span className="muted">{t('move.noAgent')}</span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="field-group">
            <label className="label" htmlFor="move-reason">
              {t('move.reason')}
            </label>
            <textarea
              id="move-reason"
              className="textarea"
              rows={4}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {targetBoard ? (
            <div className="preview">{t('move.preview', { board: targetBoard.name, id: request.id })}</div>
          ) : null}
          {targetBoard && !targetBoard.restricted && leavesRestricted ? (
            <p className="form-hint warn">{t('move.opens', { board: targetBoard.name })}</p>
          ) : null}
          {failed ? (
            <p className="error" role="alert">
              {t('common.error')}
            </p>
          ) : null}
        </>
      )}
    </Sheet>
  )
}
