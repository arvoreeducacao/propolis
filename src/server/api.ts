import { Hono } from 'hono'
import type { Config } from '../config.js'
import { listBoards } from '../domain/boards.js'

export function apiRoutes(_config: Config): Hono {
  const api = new Hono()
  api.get('/boards', (c) => c.json(listBoards()))
  return api
}
