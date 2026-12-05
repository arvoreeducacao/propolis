import { beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { openDatabase, setDatabase } from '../db/database.js'
import { findPersonBySlackId } from '../domain/people.js'
import { authRoutes } from './routes.js'

const config: Config = {
  port: 3000,
  dataDir: 'data',
  baseUrl: 'https://propolis.example.com',
  sessionSecret: 'test-secret',
  slack: { clientId: 'client-id', clientSecret: 'client-secret', teamId: 'T0000000001' },
}

function fakeFetch(team: string) {
  return (async (url: string | URL | Request) => {
    const target = String(url)
    if (target.includes('oauth.v2.access')) {
      return Response.json({
        ok: true,
        team: { id: team },
        authed_user: { id: 'U0000000001', access_token: 'xoxp-fake' },
      })
    }
    return Response.json({
      ok: true,
      user: {
        team_id: team,
        profile: { display_name: 'Ana', email: 'ana@example.com', image_192: 'https://example.com/a.png' },
      },
    })
  }) as typeof fetch
}

function cookieValue(response: Response, name: string): string | undefined {
  const header = response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`))
  return header?.split(';')[0]?.slice(name.length + 1)
}

async function startFlow(app: ReturnType<typeof authRoutes>) {
  const start = await app.request('/slack/start')
  const location = new URL(start.headers.get('location') as string)
  return { start, location, nonce: cookieValue(start, 'propolis_oauth_state') as string }
}

describe('slack sign-in', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
  })

  it('redirects to Slack with a signed state, scopes and team', async () => {
    const app = authRoutes(config, { fetch: fakeFetch('T0000000001') })
    const { start, location } = await startFlow(app)
    expect(start.status).toBe(302)
    expect(location.origin + location.pathname).toBe('https://slack.com/oauth/v2/authorize')
    expect(location.searchParams.get('client_id')).toBe('client-id')
    expect(location.searchParams.get('team')).toBe('T0000000001')
    expect(location.searchParams.get('redirect_uri')).toBe('https://propolis.example.com/auth/slack/callback')
    expect(location.searchParams.get('user_scope')).toBe(
      'chat:write,users:read,users:read.email,users.profile:read',
    )
    expect(location.searchParams.get('state')).toBeTruthy()
  })

  it('creates a session and exposes the person without the token', async () => {
    const app = authRoutes(config, { fetch: fakeFetch('T0000000001') })
    const { location, nonce } = await startFlow(app)
    const state = location.searchParams.get('state') as string
    const callback = await app.request(`/slack/callback?code=abc&state=${state}`, {
      headers: { cookie: `propolis_oauth_state=${nonce}` },
    })
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toBe('/')
    const sessionLine = callback.headers.getSetCookie().find((line) => line.startsWith('propolis_session='))
    expect(sessionLine).toContain('HttpOnly')
    expect(sessionLine).toContain('Secure')
    expect(sessionLine).toContain('SameSite=Lax')
    expect(findPersonBySlackId('U0000000001')?.slackUserToken).toBe('xoxp-fake')

    const session = cookieValue(callback, 'propolis_session') as string
    const me = await app.request('/me', { headers: { cookie: `propolis_session=${session}` } })
    const body = (await me.json()) as Record<string, unknown>
    expect(me.status).toBe(200)
    expect(body.name).toBe('Ana')
    expect(body.slackUserToken).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('xoxp')

    const logout = await app.request('/logout', {
      method: 'POST',
      headers: { cookie: `propolis_session=${session}` },
    })
    expect(logout.status).toBe(200)
    const after = await app.request('/me', { headers: { cookie: `propolis_session=${session}` } })
    expect(after.status).toBe(401)
  })

  it('rejects a different workspace', async () => {
    const app = authRoutes(config, { fetch: fakeFetch('T0000000002') })
    const { location, nonce } = await startFlow(app)
    const state = location.searchParams.get('state') as string
    const callback = await app.request(`/slack/callback?code=abc&state=${state}`, {
      headers: { cookie: `propolis_oauth_state=${nonce}` },
    })
    expect(callback.headers.get('location')).toBe('/?auth_error=wrong_team')
    expect(findPersonBySlackId('U0000000001')).toBeUndefined()
  })

  it('rejects a missing cookie nonce and a forged state', async () => {
    const app = authRoutes(config, { fetch: fakeFetch('T0000000001') })
    const { location } = await startFlow(app)
    const state = location.searchParams.get('state') as string
    const noCookie = await app.request(`/slack/callback?code=abc&state=${state}`)
    expect(noCookie.headers.get('location')).toBe('/?auth_error=invalid_state')
    const forged = await app.request('/slack/callback?code=abc&state=x.1.y', {
      headers: { cookie: 'propolis_oauth_state=x' },
    })
    expect(forged.headers.get('location')).toBe('/?auth_error=invalid_state')
  })

  it('answers 401 without a session', async () => {
    const app = authRoutes(config)
    expect((await app.request('/me')).status).toBe(401)
  })
})
