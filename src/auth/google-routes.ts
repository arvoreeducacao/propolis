import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Config } from '../config.js'
import { findPersonByEmail, upsertEmailPerson, upsertSlackPerson } from '../domain/people.js'
import type { Person } from '../domain/types.js'
import {
  APP_CREDENTIAL_MAX_BYTES,
  APP_SIGN_IN_PATH,
  appSignInEnabled,
  fromAnotherSite,
  verifyAppCredential,
} from './app-credential.js'
import {
  type GoogleConfig,
  type IdTokenClaims,
  IdTokenError,
  type Jwk,
  loadGoogleConfig,
  verifyIdToken,
} from './google.js'
import { safeNextPath } from './mcp-oauth.js'
import { enabledProviders } from './providers.js'
import { startSession } from './sign-in.js'
import { newNonce, sameNonce, signState, verifyState } from './state.js'

const STATE_COOKIE = 'propolis_google_state'
const NEXT_COOKIE = 'propolis_google_next'

export interface GoogleDeps {
  fetch?: typeof fetch
  now?: () => number
  google?: GoogleConfig
}

function firstText(...values: unknown[]): string | undefined {
  const found = values.find((value) => typeof value === 'string' && value.trim().length > 0)
  return typeof found === 'string' ? found.trim() : undefined
}

async function linkToSlack(
  request: typeof fetch,
  botToken: string | undefined,
  claims: IdTokenClaims,
): Promise<Person | undefined> {
  if (!botToken || !claims.email) return undefined
  try {
    const response = await request(
      `https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(claims.email)}`,
      { headers: { authorization: `Bearer ${botToken}` } },
    )
    const payload = (await response.json()) as { ok?: boolean; user?: Record<string, unknown> }
    const user = payload.user
    if (
      !payload.ok ||
      !user ||
      typeof user.id !== 'string' ||
      user.deleted === true ||
      user.is_bot === true
    ) {
      return undefined
    }
    const profile = (user.profile ?? {}) as Record<string, unknown>
    return upsertSlackPerson({
      slackUserId: user.id,
      name:
        firstText(profile.display_name, profile.real_name, user.real_name, claims.name, user.name) ??
        claims.email,
      email: claims.email.toLowerCase(),
      avatarUrl: firstText(profile.image_192, profile.image_72, claims.picture),
    })
  } catch (error) {
    console.error('slack lookup by email failed', error instanceof Error ? error.message : 'unknown error')
    return undefined
  }
}

export function googleRoutes(config: Config, deps: GoogleDeps = {}): Hono {
  const app = new Hono()
  const google = deps.google ?? loadGoogleConfig()
  const request = deps.fetch ?? fetch
  const now = deps.now ?? Date.now
  const baseUrl = config.baseUrl.endsWith('/') ? config.baseUrl.slice(0, -1) : config.baseUrl
  const redirectUri = `${baseUrl}${google.callbackPath}`
  const secure = baseUrl.startsWith('https://')
  const fail = (code: string) => `/?auth_error=${encodeURIComponent(code)}`
  const googleOn = () => enabledProviders(config, google).google

  const signInWith = async (c: Context, claims: IdTokenClaims) => {
    const email = (claims.email as string).toLowerCase()
    const person =
      (await linkToSlack(request, config.slack.botToken, claims)) ??
      findPersonByEmail(email) ??
      upsertEmailPerson({ email, name: firstText(claims.name) ?? email, avatarUrl: claims.picture })
    startSession(c, person.id, secure)
  }

  const refusal = (error: unknown): string => {
    if (error instanceof IdTokenError) {
      console.error('google sign-in rejected', error.code)
      return error.code === 'domain_not_allowed' ? 'domain_not_allowed' : 'invalid_token'
    }
    console.error('google sign-in failed', error instanceof Error ? error.message : 'unknown error')
    return 'oauth_failed'
  }

  app.get('/auth/google/start', (c) => {
    if (!googleOn()) return c.json({ error: 'google_sign_in_not_configured' }, 503)
    const nonce = newNonce()
    const state = signState(config.sessionSecret, nonce, now())
    setCookie(c, STATE_COOKIE, nonce, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: 600 })
    const next = safeNextPath(c.req.query('next'))
    if (next)
      setCookie(c, NEXT_COOKIE, next, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: 600 })
    else deleteCookie(c, NEXT_COOKIE, { path: '/' })
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.searchParams.set('client_id', google.clientId as string)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile')
    url.searchParams.set('state', state)
    url.searchParams.set('nonce', nonce)
    url.searchParams.set('prompt', 'select_account')
    if (google.allowedDomains.length === 1) url.searchParams.set('hd', google.allowedDomains[0] as string)
    return c.redirect(url.toString())
  })

  app.get(google.callbackPath, async (c) => {
    if (!googleOn()) return c.json({ error: 'google_sign_in_not_configured' }, 503)
    const code = c.req.query('code')
    const state = c.req.query('state')
    const cookieNonce = getCookie(c, STATE_COOKIE)
    const next = safeNextPath(getCookie(c, NEXT_COOKIE))
    deleteCookie(c, STATE_COOKIE, { path: '/' })
    deleteCookie(c, NEXT_COOKIE, { path: '/' })
    if (c.req.query('error')) return c.redirect(fail('access_denied'))
    const nonce = state ? verifyState(config.sessionSecret, state, now()) : undefined
    if (!code || !nonce || !sameNonce(nonce, cookieNonce)) return c.redirect(fail('invalid_state'))

    try {
      const tokenResponse = await request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: google.clientId as string,
          client_secret: google.clientSecret as string,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      })
      const tokens = (await tokenResponse.json()) as { id_token?: string }
      if (!tokenResponse.ok || !tokens.id_token) return c.redirect(fail('oauth_failed'))

      const keysResponse = await request('https://www.googleapis.com/oauth2/v3/certs')
      const { keys } = (await keysResponse.json()) as { keys?: Jwk[] }
      const claims = verifyIdToken(tokens.id_token, {
        keys: keys ?? [],
        clientId: google.clientId as string,
        allowedDomains: google.allowedDomains,
        nowSeconds: Math.floor(now() / 1000),
        nonce,
      })

      await signInWith(c, claims)
      return c.redirect(next ?? '/')
    } catch (error) {
      return c.redirect(fail(refusal(error)))
    }
  })

  app.post(APP_SIGN_IN_PATH, bodyLimit({ maxSize: APP_CREDENTIAL_MAX_BYTES }), async (c) => {
    if (!googleOn() || !appSignInEnabled(google)) {
      return c.json({ error: 'app_sign_in_not_configured' }, 503)
    }
    if (fromAnotherSite(c.req.header('sec-fetch-site'), c.req.header('origin'), baseUrl)) {
      return c.json({ error: 'cross_site_request' }, 403)
    }
    const form = await c.req.parseBody()
    const credential = typeof form.credential === 'string' ? form.credential : ''
    const next = safeNextPath(typeof form.return_to === 'string' ? form.return_to : undefined)
    try {
      await signInWith(c, await verifyAppCredential(credential, { google, request, nowMs: now() }))
      return c.redirect(next ?? '/', 303)
    } catch (error) {
      return c.redirect(fail(refusal(error)), 303)
    }
  })

  return app
}
