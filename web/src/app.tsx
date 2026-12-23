import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, type AppConfig, api, type Me } from './api.js'
import { useCompact } from './compact.js'
import { MenuContext } from './components/bar.js'
import { Nav } from './components/nav.js'
import { Empty, EmptyState } from './components/ui.js'
import { AppDataProvider, useAppData } from './data.js'
import { detectLocale, I18nProvider, useI18n } from './i18n.js'
import { BoardPage, BoardSkeleton } from './pages/board.js'
import { InitiativeTaskPage } from './pages/initiative-task.js'
import { InitiativePage, InitiativesIndex } from './pages/initiatives.js'
import { ArchivePage, MinePage } from './pages/lists.js'
import { NewRequestPage } from './pages/new-request.js'
import { RequestPage } from './pages/request.js'
import { SettingsPage } from './pages/settings.js'
import { NEXT_PAGE_KEY, SignInPage } from './pages/signin.js'
import { Router, useRouter } from './router.js'
import { ThemeProvider } from './theme.js'

type Session =
  | { state: 'loading' }
  | { state: 'anonymous' }
  | { state: 'ready'; me: Me }
  | { state: 'failed' }

export function App() {
  const [config, setConfig] = useState<AppConfig | undefined>(undefined)

  useEffect(() => {
    api<AppConfig>('/config')
      .then(setConfig)
      .catch(() => setConfig({ locale: 'en', mcpUrl: '' }))
  }, [])

  if (!config) return null
  return (
    <ThemeProvider>
      <I18nProvider locale={detectLocale(config.locale)}>
        <Router>
          <Gate config={config} />
        </Router>
      </I18nProvider>
    </ThemeProvider>
  )
}

function Gate({ config }: { config: AppConfig }) {
  const [session, setSession] = useState<Session>({ state: 'loading' })
  const { t } = useI18n()

  useEffect(() => {
    document.title = t('app.name')
  }, [t])

  useEffect(() => {
    api<Me>('/me')
      .then((me) => setSession({ state: 'ready', me }))
      .catch((error: unknown) =>
        setSession(
          error instanceof ApiError && error.status === 401 ? { state: 'anonymous' } : { state: 'failed' },
        ),
      )
  }, [])

  if (session.state === 'loading') return null
  if (session.state === 'anonymous') return <SignInPage />
  if (session.state === 'failed')
    return (
      <p className="empty" role="alert">
        {t('common.error')}
      </p>
    )
  return (
    <AppDataProvider me={session.me} config={config}>
      <Shell />
    </AppDataProvider>
  )
}

function Shell() {
  const { navigate, search } = useRouter()
  const { t } = useI18n()
  const compact = useCompact()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  wasOpen.current = menuOpen
  const drawerOpen = compact && menuOpen

  const setOpen = useCallback((next: boolean) => {
    setMenuOpen(next)
    if (!next) requestAnimationFrame(() => menuButton.current?.focus({ preventScroll: true }))
  }, [])
  const menu = useMemo(() => ({ open: menuOpen, setOpen, button: menuButton }), [menuOpen, setOpen])

  // biome-ignore lint/correctness/useExhaustiveDependencies: every navigation brings a new search object
  useEffect(() => {
    if (wasOpen.current) setOpen(false)
  }, [search, setOpen])

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen, setOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'c') {
        event.preventDefault()
        navigate('/new')
      }
      if (event.key === '/') {
        const search = document.getElementById('board-search')
        if (search) {
          event.preventDefault()
          search.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  return (
    <MenuContext.Provider value={menu}>
      <div className="shell">
        <Nav hidden={compact && !menuOpen} open={drawerOpen} />
        <button
          type="button"
          className={`phone-only nav-veil ${drawerOpen ? 'open' : ''}`}
          aria-label={t('nav.close')}
          tabIndex={-1}
          inert={!drawerOpen}
          onClick={() => setOpen(false)}
        />
        <main className="main" inert={drawerOpen}>
          <Routes />
        </main>
      </div>
    </MenuContext.Provider>
  )
}

function Routes() {
  const { path } = useRouter()
  const { boards } = useAppData()
  const { navigate } = useRouter()
  const { t } = useI18n()
  const segments = path.split('/').filter(Boolean).map(decodeURIComponent)
  const home = boards?.boards.find((board) => board.canManage)?.id

  useEffect(() => {
    if (segments.length === 0 && home) navigate(`/b/${encodeURIComponent(home)}`, { replace: true })
  }, [segments.length, home, navigate])

  useEffect(() => {
    let next: string | null = null
    try {
      next = sessionStorage.getItem(NEXT_PAGE_KEY)
      sessionStorage.removeItem(NEXT_PAGE_KEY)
    } catch {
      next = null
    }
    if (next?.startsWith('/') && !next.startsWith('//')) navigate(next, { replace: true })
  }, [navigate])

  const [first, second, third, fourth] = segments
  if (first === 'b' && second && third === 'settings') return <SettingsPage key={second} boardId={second} />
  if (first === 'b' && second && !third) return <BoardPage key={second} boardId={second} />
  if (first === 'r' && second && !third) return <RequestPage key={second} requestId={second} />
  if (first === 'b' && second && third === 'new') return <NewRequestPage key={second} boardId={second} />
  if (first === 'new' && !second) return <NewRequestPage />
  if (first === 'mine' && !second) return <MinePage />
  if (first === 'archive' && !second) return <ArchivePage />
  if (first === 'initiatives' && !second) return <InitiativesIndex />
  if (first === 'initiatives' && second && !third)
    return <InitiativePage key={second} initiativeId={second} />
  if (first === 'initiatives' && second && third === 't' && fourth)
    return <InitiativeTaskPage key={`${second}/${fourth}`} initiativeId={second} number={fourth} />
  if (segments.length === 0) {
    if (!boards || home) return <BoardSkeleton />
    return (
      <div className="board-empty">
        <EmptyState icon="hexagon" title={t('home.emptyTitle')}>
          {t('home.emptyText')}
        </EmptyState>
      </div>
    )
  }
  return <Empty>{t('common.notFound')}</Empty>
}
