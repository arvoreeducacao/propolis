import { useRef, useState } from 'react'
import { useI18n } from '../i18n.js'
import { Icon, type IconName } from './icons.js'
import { Popover } from './popover.js'

export interface MoreAction {
  icon: IconName
  text: string
  onPick: () => void
}

export function MoreMenu({ actions }: { actions: MoreAction[] }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  if (actions.length === 0) return null
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="icon-button phone-only"
        aria-label={t('common.more')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="dots" size={20} />
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          label={t('common.more')}
          align="end"
          className="menu"
          onClose={() => setOpen(false)}
        >
          {actions.map((action) => (
            <button
              key={action.text}
              type="button"
              className="menu-item"
              onClick={() => {
                setOpen(false)
                action.onPick()
              }}
            >
              <Icon name={action.icon} size={18} />
              {action.text}
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  )
}
