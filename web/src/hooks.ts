import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'

export interface ApiState<T> {
  data: T | undefined
  error: Error | undefined
  loading: boolean
  reload: () => Promise<void>
}

const kept = new Map<string, unknown>()

function keptFor<T>(path: string | null, keep: boolean): T | undefined {
  return keep && path !== null ? (kept.get(path) as T | undefined) : undefined
}

export function useApi<T>(path: string | null, intervalMs = 0, keep = false): ApiState<T> {
  const [data, setData] = useState<T | undefined>(() => keptFor<T>(path, keep))
  const [error, setError] = useState<Error | undefined>(undefined)
  const [loading, setLoading] = useState(path !== null)
  const active = useRef(path)
  active.current = path

  const load = useCallback(async () => {
    if (path === null) return
    try {
      const result = await api<T>(path)
      if (keep) kept.set(path, result)
      if (active.current === path) {
        setData(result)
        setError(undefined)
      }
    } catch (caught) {
      if (active.current === path) setError(caught as Error)
    } finally {
      if (active.current === path) setLoading(false)
    }
  }, [path, keep])

  useEffect(() => {
    setData(keptFor<T>(path, keep))
    setError(undefined)
    setLoading(path !== null)
    void load()
    if (!intervalMs || path === null) return
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, intervalMs)
    return () => clearInterval(timer)
  }, [load, intervalMs, path, keep])

  return { data, error, loading, reload: load }
}
