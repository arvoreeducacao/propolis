import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { PublicPerson } from '../api.js'
import { initials, type StageName } from '../format.js'
import { useI18n } from '../i18n.js'
import { Bar } from './bar.js'
import { Icon, type IconName } from './icons.js'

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
  const [broken, setBroken] = useState<string | undefined>(undefined)
  const imageUrl = person?.avatarUrl
  return (
    <span className={`avatar ${size ?? ''}`} aria-hidden="true">
      {imageUrl && broken !== imageUrl ? (
        <img src={imageUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(imageUrl)} />
      ) : (
        initials(person?.name)
      )}
    </span>
  )
}

const AGENT_GLYPH = { xs: 9, sm: 11, md: 13, lg: 15, xl: 18 } as const

export function AgentAvatar({
  imageUrl,
  size = 'md',
}: {
  imageUrl?: string
  size?: keyof typeof AGENT_GLYPH
}) {
  const [broken, setBroken] = useState<string | undefined>(undefined)
  const showImage = Boolean(imageUrl) && broken !== imageUrl
  return (
    <span className={`avatar agent-avatar ${size === 'md' ? '' : size}`} aria-hidden="true">
      {showImage ? (
        <img src={imageUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(imageUrl)} />
      ) : (
        <Icon name="sparkle" size={AGENT_GLYPH[size]} />
      )}
    </span>
  )
}

export function AgentTag() {
  const { t } = useI18n()
  return <small className="agent-tag">{t('agent.tag')}</small>
}

export function TypeTag({ color, label }: { color?: string; label: string }) {
  return (
    <span className="tag" title={label}>
      <span className="tag-dot" style={{ background: color ?? '#9A9AA3' }} />
      <span className="tag-label">{label}</span>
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
  return (
    <>
      <div className="phone-only">
        <Bar>{null}</Bar>
      </div>
      <p className="empty">{children}</p>
    </>
  )
}

export function EmptyState({
  icon,
  title,
  children,
  actions,
  compact,
}: {
  icon: IconName
  title: string
  children?: ReactNode
  actions?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={`empty-state ${compact ? 'compact' : ''}`}>
      <span className="empty-icon">
        <Icon name={icon} size={compact ? 16 : 20} />
      </span>
      <div className="empty-copy">
        <h2>{title}</h2>
        {children ? <p>{children}</p> : null}
      </div>
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </div>
  )
}

export function Skeleton({
  width,
  height = 12,
  round,
}: {
  width?: number | string
  height?: number
  round?: boolean
}) {
  return <span className={`skeleton ${round ? 'round' : ''}`} style={{ width, height }} />
}

export function Loading({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useI18n()
  return (
    <div className={className} role="status" aria-busy="true" aria-label={t('common.loading')}>
      {children}
    </div>
  )
}

export function BarSkeleton({ back }: { back?: string }) {
  return (
    <Bar back={back}>
      <Skeleton width={150} height={14} />
      <span className="spacer" />
      <Skeleton width={180} height={30} />
      <Skeleton width={96} height={28} />
    </Bar>
  )
}

const ROW_KEYS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']

export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="list" aria-hidden="true">
      {ROW_KEYS.slice(0, rows).map((key, index) => (
        <div className="request-row" key={key}>
          <Skeleton width={14} height={16} />
          <Skeleton width={58} />
          <Skeleton width={`${72 - ((index * 13) % 34)}%`} height={13} />
          <Skeleton width={64} height={20} />
          <Skeleton width={40} />
          <Skeleton width={20} height={20} round />
          <Skeleton width={32} />
        </div>
      ))}
    </div>
  )
}

export function PageState({ loading, error }: { loading: boolean; error?: Error }) {
  const { t } = useI18n()
  if (loading)
    return (
      <Loading>
        <RowsSkeleton rows={4} />
      </Loading>
    )
  if (error)
    return (
      <p className="empty" role="alert">
        {t('common.error')}
      </p>
    )
  return null
}

export function RequestSkeleton() {
  return (
    <Loading className="fill">
      <BarSkeleton back="/" />
      <div className="request-body" aria-hidden="true">
        <div className="doc">
          <div className="skeleton-stack">
            <Skeleton width="56%" height={24} />
            <Skeleton width="34%" />
          </div>
          {['m1', 'm2', 'm3'].map((key, index) => (
            <div className="msg" key={key}>
              <Skeleton width={28} height={28} round />
              <div className="skeleton-stack">
                <Skeleton width={160} />
                <Skeleton width={`${82 - index * 17}%`} height={13} />
                <Skeleton width={`${54 - index * 9}%`} height={13} />
              </div>
            </div>
          ))}
        </div>
        <aside className="side">
          {['p1', 'p2', 'p3', 'p4'].map((key) => (
            <Skeleton key={key} width="70%" height={22} />
          ))}
          <hr />
          {['d1', 'd2', 'd3'].map((key) => (
            <Skeleton key={key} width="100%" />
          ))}
        </aside>
      </div>
    </Loading>
  )
}

export function SettingsSkeleton() {
  return (
    <Loading className="fill">
      <BarSkeleton back="/" />
      <div className="page" aria-hidden="true">
        <div className="skeleton-stack hero-skeleton">
          <Skeleton width={180} height={26} />
          <Skeleton width={320} />
        </div>
        {['s1', 's2', 's3'].map((key, index) => (
          <section className="section" key={key}>
            <div className="skeleton-stack">
              <Skeleton width={150} height={15} />
              <Skeleton width={190} height={11} />
            </div>
            <div className="list">
              {['a', 'b', 'c'].slice(0, 3 - (index % 2)).map((row) => (
                <div className="row" key={row}>
                  <Skeleton width={28} height={28} />
                  <div className="skeleton-stack">
                    <Skeleton width={140} height={13} />
                    <Skeleton width="62%" height={11} />
                  </div>
                  <Skeleton width={30} height={18} />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Loading>
  )
}

export function FormSkeleton() {
  return (
    <Loading className="fill">
      <BarSkeleton back="/" />
      <div className="page form-page" aria-hidden="true">
        <Skeleton width={200} height={26} />
        {['f1', 'f2', 'f3', 'f4'].map((key, index) => (
          <div className="field-group" key={key}>
            <Skeleton width={70} height={10} />
            <Skeleton width="100%" height={index === 2 ? 110 : 32} />
          </div>
        ))}
      </div>
    </Loading>
  )
}
