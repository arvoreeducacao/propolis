import { type ReactNode, useState } from 'react'
import { useCompact } from '../compact.js'
import { useI18n } from '../i18n.js'
import { Icon } from './icons.js'
import { Sheet } from './ui.js'

export function SideDetails({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  if (useCompact()) return null
  return (
    <aside className="side" aria-label={t('side.details')}>
      {children}
    </aside>
  )
}

export function FactRow({ facts, details }: { facts: ReactNode; details: ReactNode }) {
  const { t } = useI18n()
  const compact = useCompact()
  const [open, setOpen] = useState(false)
  if (!compact) return null
  return (
    <div className="fact-row">
      {facts}
      <button
        type="button"
        className="choice-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="sliders" size={16} />
        {t('side.details')}
      </button>
      {open ? (
        <Sheet title={t('side.details')} onClose={() => setOpen(false)}>
          <div className="side">{details}</div>
        </Sheet>
      ) : null}
    </div>
  )
}
