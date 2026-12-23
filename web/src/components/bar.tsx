import { createContext, type ReactNode, type RefObject, useContext, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'
import { Icon } from './icons.js'

export const MENU_ID = 'main-menu'

interface MenuValue {
  open: boolean
  setOpen: (next: boolean) => void
  button: RefObject<HTMLButtonElement | null>
}

export const MenuContext = createContext<MenuValue>({
  open: false,
  setOpen: () => {},
  button: { current: null },
})

export function Bar({ back, create, children }: { back?: string; create?: string; children: ReactNode }) {
  const { t } = useI18n()
  const { goBack } = useRouter()
  const menu = useContext(MenuContext)
  return (
    <div className="bar">
      {back ? (
        <button
          type="button"
          className="icon-button phone-only bar-lead"
          aria-label={t('common.back')}
          onClick={() => goBack(back)}
        >
          <Icon name="caret-left" size={20} />
        </button>
      ) : (
        <button
          ref={menu.button}
          type="button"
          className="icon-button phone-only bar-lead"
          aria-label={t('nav.open')}
          aria-expanded={menu.open}
          aria-controls={MENU_ID}
          onClick={() => menu.setOpen(true)}
        >
          <Icon name="list" size={20} />
        </button>
      )}
      {children}
      {create ? (
        <Link to={create} className="phone-only bar-create" aria-label={t('nav.new')}>
          <Icon name="plus" size={18} />
        </Link>
      ) : null}
    </div>
  )
}

export function BarSearch({
  id,
  label,
  shortcut,
  value,
  onChange,
}: {
  id?: string
  label: string
  shortcut?: string
  value: string
  onChange: (next: string) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(value !== '')
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  const show = () => {
    flushSync(() => setOpen(true))
    input.current?.focus()
  }
  const hide = () => {
    onChange('')
    flushSync(() => setOpen(false))
    button.current?.focus()
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className="icon-button phone-only bar-search-button"
        aria-label={label}
        aria-expanded={open}
        onClick={show}
      >
        <Icon name="search" size={20} />
      </button>
      <div className={`bar-search ${open ? 'open' : ''}`}>
        <label className="search">
          <Icon name="search" size={15} />
          <input
            ref={input}
            id={id}
            type="search"
            enterKeyHint="search"
            placeholder={label}
            aria-label={label}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          {shortcut ? <kbd>{shortcut}</kbd> : null}
        </label>
        <button
          type="button"
          className="icon-button phone-only"
          aria-label={t('nav.closeSearch')}
          onClick={hide}
        >
          <Icon name="x" size={18} />
        </button>
      </div>
    </>
  )
}
