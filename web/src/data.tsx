import { createContext, type ReactNode, useContext, useMemo } from 'react'
import type { AppConfig, BoardsResponse, Me, PublicPerson } from './api.js'
import { useApi } from './hooks.js'

interface AppData {
  me: Me
  config: AppConfig
  boards: BoardsResponse | undefined
  people: PublicPerson[]
  personById: (id: string | undefined) => PublicPerson | undefined
  reloadBoards: () => Promise<void>
  reloadPeople: () => Promise<void>
}

const AppDataContext = createContext<AppData | undefined>(undefined)

export function AppDataProvider({
  me,
  config,
  children,
}: {
  me: Me
  config: AppConfig
  children: ReactNode
}) {
  const boards = useApi<BoardsResponse>('/boards', 15000)
  const people = useApi<PublicPerson[]>('/people', 60000)

  const value = useMemo<AppData>(() => {
    const list = people.data ?? []
    const index = new Map(list.map((person) => [person.id, person]))
    return {
      me,
      config,
      boards: boards.data,
      people: list,
      personById: (id) => (id ? index.get(id) : undefined),
      reloadBoards: boards.reload,
      reloadPeople: people.reload,
    }
  }, [me, config, boards.data, boards.reload, people.data, people.reload])

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>
}

export function useAppData(): AppData {
  const value = useContext(AppDataContext)
  if (!value) throw new Error('AppDataProvider is missing')
  return value
}
