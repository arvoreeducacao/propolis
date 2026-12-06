import { type ReactNode, useEffect, useRef } from 'react'
import type { PublicPerson } from '../api.js'
import { initials, type StageName } from '../format.js'
import { useI18n } from '../i18n.js'
import { Icon } from './icons.js'

const STAGE_LEVEL: Record<StageName, string> = {
  new: 's1',
  investigating: 's2',
  doing: 's3',
  waiting_requester: 's4',
  done: 's5',
}

export function StageGlyph({ stage }: { stage: StageName }) {
  return <span className={`glyph ${STAGE_LEVEL[stage]}`} aria-hidden="true" />
}

export function Avatar({
  person,
  size,
}: {
  person?: Pick<PublicPerson, 'name'> & { avatarUrl?: string }
  size?: 'sm' | 'lg'
}) {
  return (
    <span className={`avatar ${size ?? ''}`} aria-hidden="true">
      {person?.avatarUrl ? (
        <img src={person.avatarUrl} alt="" referrerPolicy="no-referrer" />
      ) : (
        initials(person?.name)
      )}
    </span>
  )
}

export function AgentAvatar({ name }: { name: string }) {
  return (
    <span className="avatar agent-avatar" aria-hidden="true">
      {initials(name).charAt(0)}
    </span>
  )
}

export function TypeTag({ color, label }: { color?: string; label: string }) {
  return (
    <span className="tag">
      <span className="tag-dot" style={{ background: color ?? '#9A9AA3' }} />
      {label}
    </span>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    />
  )
}

export function Sheet({
  title,
  lede,
  onClose,
  children,
  footer,
}: {
  title: string
  lede?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  const { t } = useI18n()
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    ref.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <>
      <button type="button" className="veil" aria-label={t('common.close')} tabIndex={-1} onClick={onClose} />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="sheet-head">
          <div>
            <h2>{title}</h2>
            {lede ? <p>{lede}</p> : null}
          </div>
          <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}>
            <Icon name="x" size={17} />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer ? <div className="sheet-foot">{footer}</div> : null}
      </aside>
    </>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

export function PageState({ loading, error }: { loading: boolean; error?: Error }) {
  const { t } = useI18n()
  if (loading)
    return (
      <p className="empty" role="status">
        {t('common.loading')}
      </p>
    )
  if (error)
    return (
      <p className="empty" role="alert">
        {t('common.error')}
      </p>
    )
  return null
}
