import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { agentWebhookRoutes } from '../agents/webhook.js'
import { googleRoutes } from '../auth/google-routes.js'
import { mcpOAuthRoutes } from '../auth/mcp-oauth.js'
import { authRoutes } from '../auth/routes.js'
import type { Config } from '../config.js'
import { colmeiaRoutes } from '../internal/colmeia.js'
import { intakePathRoutes, intakeRoutes } from '../intake/routes.js'
import { mcpRoutes } from '../mcp/routes.js'
import { slackRelayRoutes } from '../slack/relay.js'
import { apiRoutes } from './api.js'

export function createApp(config: Config): Hono {
  const app = new Hono()
  app.get('/healthz', (c) => c.text('ok'))
  app.route('/', googleRoutes(config))
  app.route('/', mcpOAuthRoutes(config))
  app.route('/auth', authRoutes(config))
  app.route('/internal/colmeia', colmeiaRoutes(config))
  app.route('/api/intake', intakeRoutes(config))
  app.route('/api', apiRoutes(config))
  app.route('/mcp', mcpRoutes(config))
  app.route('/webhooks/agents', agentWebhookRoutes(config))
  app.route('/slack/relay', slackRelayRoutes())
  app.route('/', intakePathRoutes(config))
  const webRoot = join(process.cwd(), 'dist/web')
  if (existsSync(webRoot)) {
    app.use('/assets/*', serveStatic({ root: 'dist/web' }))
    const index = readFileSync(join(webRoot, 'index.html'), 'utf8')
    app.get('*', (c) => {
      const path = c.req.path
      if (
        ['/api', '/auth', '/mcp', '/webhooks', '/internal', '/oauth', '/.well-known'].some(
          (prefix) => path === prefix || path.startsWith(`${prefix}/`),
        )
      ) {
        return c.json({ error: 'not_found' }, 404)
      }
      return c.html(index)
    })
  }
  return app
}
