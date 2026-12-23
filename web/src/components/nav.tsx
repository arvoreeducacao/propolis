import { useContext, useEffect, useRef, useState } from 'react'
import { useAppData } from '../data.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'
import { THEME_PREFERENCES, type ThemePreference, useTheme } from '../theme.js'
import { MENU_ID, MenuContext } from './bar.js'
import { Icon, type IconName, Logo } from './icons.js'
import { Popover } from './popover.js'
import { Avatar } from './ui.js'

const THEME_ICON: Record<ThemePreference, IconName> = { system: 'monitor', light: 'sun', dark: 'moon' }

export function Nav({ hidden, open }: { hidden: boolean; open: boolean }) {
  const { t } = useI18n()
  const { setOpen } = useContext(MenuContext)
  const closeButton = useRef<HTMLButtonElement>(null)
  const { path } = useRouter()
  const { boards } = useAppData()
  const boardMatch = path.match(/^\/b\/([^/]+)/)
  const requestMatch = path.match(/^\/r\/([^/]+)/)
  const requestId = requestMatch ? decodeURIComponent(requestMatch[1] ?? '') : undefined
  const managed = (boards?.boards ?? []).filter((board) => board.canManage)
  const activeBoard = boardMatch
    ? decodeURIComponent(boardMatch[1] ?? '')
    : boards?.boards.find((board) => requestId?.startsWith(board.prefix))?.id

  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true })
  }, [open])

  return (
    <nav id={MENU_ID} className={`nav ${open ? 'open' : ''}`} aria-label={t('nav.main')} inert={hidden}>
      <Link to="/" className="brand">
        <Logo size={28} />
        <span>{t('app.name')}</span>
      </Link>
      <button
        ref={closeButton}
        type="button"
        className="icon-button phone-only nav-close"
        aria-label={t('nav.close')}
        onClick={() => setOpen(false)}
      >
        <Icon name="x" size={18} />
      </button>
      <Link to="/new" className={`nav-new ${path === '/new' ? 'active' : ''}`}>
        <Icon name="plus" size={15} />
        {t('nav.new')}
        <kbd>C</kbd>
      </Link>
      <Link to="/mine" className={`nav-item ${path === '/mine' ? 'active' : ''}`}>
        <Icon name="user" size={17} />
        {t('nav.mine')}
        {boards && boards.mine > 0 ? <span className="nav-count hot">{boards.mine}</span> : null}
      </Link>
      <Link to="/archive" className={`nav-item ${path === '/archive' ? 'active' : ''}`}>
        <Icon name="archive" size={17} />
        {t('nav.archive')}
      </Link>
      <Link
        to="/initiatives"
        className={`nav-item ${path === '/initiatives' || path.startsWith('/initiatives/') ? 'active' : ''}`}
      >
        <Icon name="calendar" size={17} />
        {t('nav.initiatives')}
      </Link>
      <div className="nav-heading">{t('nav.boards')}</div>
      {managed.map((board) => (
        <Link
          key={board.id}
          to={`/b/${encodeURIComponent(board.id)}`}
          className={`nav-item board-item ${activeBoard === board.id ? 'active' : ''}`}
          aria-current={activeBoard === board.id ? 'page' : undefined}
        >
          {board.restricted ? (
            <span className="board-lock">
              <Icon name="lock" size={13} />
            </span>
          ) : (
            <span className="board-dot" />
          )}
          {board.name}
          {board.restricted ? <span className="visually-hidden">, {t('board.restricted')}</span> : null}
          <span className="nav-count">{board.openCount}</span>
        </Link>
      ))}
      <AccountMenu />
    </nav>
  )
}

function AccountMenu() {
  const { t } = useI18n()
  const { me } = useAppData()
  const { preference, setPreference } = useTheme()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)

  const signOut = async () => {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined)
    window.location.assign('/')
  }

  return (
    <div className="account">
      <button
        ref={anchor}
        type="button"
        className="account-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('menu.account')}
        onClick={() => setOpen(!open)}
      >
        <Avatar person={me} />
        <span className="who">
          {me.name}
          <span>
            <Icon name="slack" size={12} />
            {me.slackConnected ? t('nav.slackConnected') : t('nav.slackMissing')}
          </span>
        </span>
        <Icon name="dots" size={16} />
      </button>
      {open ? (
        <Popover anchor={anchor} label={t('menu.account')} onClose={() => setOpen(false)} className="menu">
          <div className="menu-head">
            <b>{me.name}</b>
            {me.email ? <span>{me.email}</span> : null}
          </div>
          <div className="menu-group">
            <div className="menu-label" id="theme-label">
              {t('menu.theme')}
            </div>
            <fieldset className="segmented wide" aria-labelledby="theme-label">
              {THEME_PREFERENCES.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={preference === option}
                  className={preference === option ? 'on' : ''}
                  onClick={() => setPreference(option)}
                >
                  <Icon name={THEME_ICON[option]} size={14} />
                  {t(`theme.${option}` as MessageKey)}
                </button>
              ))}
            </fieldset>
          </div>
          <button type="button" className="menu-item" onClick={signOut}>
            <Icon name="sign-out" size={15} />
            {t('menu.signOut')}
          </button>
        </Popover>
      ) : null}
    </div>
  )
}
