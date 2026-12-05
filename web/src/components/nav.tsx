import { useAppData } from '../data.js'
import { useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'
import { Icon, Logo } from './icons.js'
import { Avatar } from './ui.js'

export function Nav() {
  const { t } = useI18n()
  const { path } = useRouter()
  const { boards, me } = useAppData()
  const boardMatch = path.match(/^\/b\/([^/]+)/)
  const requestMatch = path.match(/^\/r\/([^/]+)/)
  const requestId = requestMatch ? decodeURIComponent(requestMatch[1] ?? '') : undefined
  const activeBoard = boardMatch
    ? decodeURIComponent(boardMatch[1] ?? '')
    : boards?.boards.find((board) => requestId?.startsWith(board.prefix))?.id

  return (
    <nav className="nav" aria-label={t('nav.main')}>
      <Link to="/" className="brand">
        <Logo />
        <span>{t('app.name')}</span>
      </Link>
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
      <Link to="/initiatives" className={`nav-item ${path === '/initiatives' ? 'active' : ''}`}>
        <Icon name="calendar" size={17} />
        {t('nav.initiatives')}
      </Link>
      <div className="nav-heading">{t('nav.boards')}</div>
      {boards?.boards.map((board) => (
        <Link
          key={board.id}
          to={`/b/${encodeURIComponent(board.id)}`}
          className={`nav-item board-item ${activeBoard === board.id ? 'active' : ''}`}
          aria-current={activeBoard === board.id ? 'page' : undefined}
        >
          <span className="board-dot" />
          {board.name}
          <span className="nav-count">{board.openCount}</span>
        </Link>
      ))}
      <div className="account">
        <Avatar person={me} />
        <div className="who">
          {me.name}
          <span>
            <Icon name="slack" size={12} />
            {me.slackConnected ? t('nav.slackConnected') : t('nav.slackMissing')}
          </span>
        </div>
      </div>
    </nav>
  )
}
