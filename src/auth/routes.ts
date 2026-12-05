import { Hono } from 'hono'
import type { Config } from '../config.js'

export function authRoutes(_config: Config): Hono {
  return new Hono()
}
