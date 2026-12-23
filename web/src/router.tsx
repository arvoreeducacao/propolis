import {
  type AnchorHTMLAttributes,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'

interface RouterValue {
  path: string
  search: URLSearchParams
  returned: boolean
  navigate: (to: string, options?: { replace?: boolean }) => void
  goBack: (fallback: string) => void
}

const RouterContext = createContext<RouterValue>({
  path: '/',
  search: new URLSearchParams(),
  returned: false,
  navigate: () => {},
  goBack: () => {},
})

function depth(): number {
  const state = window.history.state as { depth?: number } | null
  return state?.depth ?? 0
}

function here(): { path: string; search: string } {
  return { path: window.location.pathname, search: window.location.search }
}

export function Router({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState({ ...here(), returned: false })

  useEffect(() => {
    const onPop = () => setLocation({ ...here(), returned: true })
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    if (options?.replace) window.history.replaceState({ depth: depth() }, '', to)
    else window.history.pushState({ depth: depth() + 1 }, '', to)
    setLocation({ ...here(), returned: false })
    window.scrollTo(0, 0)
  }, [])

  const goBack = useCallback(
    (fallback: string) => {
      if (depth() > 0) window.history.back()
      else navigate(fallback, { replace: true })
    },
    [navigate],
  )

  const value = useMemo(
    () => ({
      path: location.path,
      search: new URLSearchParams(location.search),
      returned: location.returned,
      navigate,
      goBack,
    }),
    [location, navigate, goBack],
  )
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterValue {
  return useContext(RouterContext)
}

export function Link({
  to,
  onClick,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { navigate } = useRouter()
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
          return
        event.preventDefault()
        navigate(to)
      }}
    >
      {children}
    </a>
  )
}
