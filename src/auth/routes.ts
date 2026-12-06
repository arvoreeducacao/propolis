import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Config } from '../config.js'
import { deleteSession, upsertSlackPerson } from '../domain/people.js'
import { type GoogleConfig, loadGoogleConfig } from './google.js'
import { enabledProviders } from './providers.js'
import { currentPerson, SESSION_COOKIE } from './session.js'
import { startSession } from './sign-in.js'
import { newNonce, sameNonce, signState, verifyState } from './state.js'

const STATE_COOKIE = 'propolis_oauth_state'
const USER_SCOPES = 'chat:write,users:read,users:read.email,users.profile:read'

export interface AuthDeps {
  fetch?: typeof fetch
  now?: () => number
  google?: GoogleConfig
}

interface SlackProfile {
  name: string
  email?: string
  avatarUrl?: string
  teamId?: string
}

function stripTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value
}

function pickName(user: Record<string, unknown>): string {
  const profile = (user.profile ?? {}) as Record<string, unknown>
  const candidates = [profile.display_name, profile.real_name, user.real_name, user.name]
  const found = candidates.find((value) => typeof value === 'string' && value.trim().length > 0)
  return typeof found === 'string' ? found.trim() : 'Unknown'
}

export function parseProfile(payload: Record<string, unknown>): SlackProfile {
  const user = (payload.user ?? {}) as Record<string, unknown>
  const profile = (user.profile ?? {}) as Record<string, unknown>
  const avatar = profile.image_192 ?? profile.image_72 ?? profile.image_512
  return {
    name: pickName(user),
    email: typeof profile.email === 'string' ? profile.email : undefined,
    avatarUrl: typeof avatar === 'string' ? avatar : undefined,
    teamId: typeof user.team_id === 'string' ? user.team_id : undefined,
  }
}

export function authRoutes(config: Config, deps: AuthDeps = {}): Hono {
  const app = new Hono()
  const request = deps.fetch ?? fetch
  const now = deps.now ?? Date.now
  const baseUrl = stripTrailingSlash(config.baseUrl)
  const redirectUri = `${baseUrl}/auth/slack/callback`
  const secure = baseUrl.startsWith('https://')

  const fail = (code: string) => `/?auth_error=${encodeURIComponent(code)}`
  const slackEnabled = () => enabledProviders(config, deps.google ?? loadGoogleConfig()).slack

  app.get('/slack/start', (c) => {
    const { clientId, teamId } = config.slack
    if (!clientId || !config.slack.clientSecret || !slackEnabled()) {
      return c.json({ error: 'slack_sign_in_not_configured' }, 503)
    }
    const nonce = newNonce()
    const state = signState(config.sessionSecret, nonce, now())
    setCookie(c, STATE_COOKIE, nonce, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/auth',
      maxAge: 600,
    })
    const url = new URL('https://slack.com/oauth/v2/authorize')
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('user_scope', USER_SCOPES)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    if (teamId) url.searchParams.set('team', teamId)
    return c.redirect(url.toString())
  })

  app.get('/slack/callback', async (c) => {
    const { clientId, clientSecret, teamId } = config.slack
    if (!clientId || !clientSecret || !slackEnabled()) {
      return c.json({ error: 'slack_sign_in_not_configured' }, 503)
    }
    const oauthError = c.req.query('error')
    const code = c.req.query('code')
    const state = c.req.query('state')
    const cookieNonce = getCookie(c, STATE_COOKIE)
    deleteCookie(c, STATE_COOKIE, { path: '/auth' })
    if (oauthError) return c.redirect(fail('access_denied'))
    const nonce = state ? verifyState(config.sessionSecret, state, now()) : undefined
    if (!code || !nonce || !sameNonce(nonce, cookieNonce)) return c.redirect(fail('invalid_state'))

    try {
      const tokenResponse = await request('https://slack.com/api/oauth.v2.access', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      })
      const access = (await tokenResponse.json()) as {
        ok?: boolean
        authed_user?: { id?: string; access_token?: string }
        team?: { id?: string }
      }
      const userId = access.authed_user?.id
      const userToken = access.authed_user?.access_token
      if (!access.ok || !userId || !userToken) return c.redirect(fail('oauth_failed'))
      if (teamId && access.team?.id !== teamId) return c.redirect(fail('wrong_team'))

      const infoResponse = await request(
        `https://slack.com/api/users.info?user=${encodeURIComponent(userId)}`,
        {
          headers: { authorization: `Bearer ${userToken}` },
        },
      )
      const info = (await infoResponse.json()) as Record<string, unknown>
      if (!info.ok) return c.redirect(fail('profile_failed'))
      const profile = parseProfile(info)
      if (teamId && profile.teamId && profile.teamId !== teamId) return c.redirect(fail('wrong_team'))

      const person = upsertSlackPerson({
        slackUserId: userId,
        name: profile.name,
        email: profile.email,
        avatarUrl: profile.avatarUrl,
        slackUserToken: userToken,
      })
      startSession(c, person.id, secure)
      return c.redirect('/')
    } catch (error) {
      console.error('slack sign-in failed', error instanceof Error ? error.message : 'unknown error')
      return c.redirect(fail('oauth_failed'))
    }
  })

  app.get('/providers', (c) => c.json(enabledProviders(config, deps.google ?? loadGoogleConfig())))

  app.get('/me', (c) => {
    const person = currentPerson(c)
    if (!person) return c.json({ error: 'unauthenticated' }, 401)
    return c.json({
      id: person.id,
      slackUserId: person.slackUserId,
      name: person.name,
      email: person.email,
      avatarUrl: person.avatarUrl,
    })
  })

  app.post('/logout', (c) => {
    const sessionId = getCookie(c, SESSION_COOKIE)
    if (sessionId) deleteSession(sessionId)
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  return app
}
