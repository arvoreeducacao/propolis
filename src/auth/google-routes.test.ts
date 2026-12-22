import { beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { findPersonBySlackId, getPerson, upsertSlackPerson } from '../domain/people.js'
import type { IdTokenClaims } from './google.js'
import { jwkOf, pair, signToken, validClaims } from './google-fixtures.js'
import { googleRoutes } from './google-routes.js'
import { authRoutes } from './routes.js'

const NOW_MS = 1_800_000_000_000
let currentNonce = ''
const google = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  allowedDomains: ['example.com'],
  callbackPath: '/registered/callback',
  appClientIds: ['app-android', 'app-ios'],
}
const baseConfig: Config = {
  port: 3000,
  dataDir: 'data',
  baseUrl: 'https://propolis.example.com',
  sessionSecret: 'test-secret',
  slack: {},
}

function fakeFetch(claims: Partial<IdTokenClaims>, slackUser?: Record<string, unknown>) {
  const calls: string[] = []
  const fetcher = (async (url: string | URL | Request) => {
    const target = String(url)
    calls.push(target)
    if (target.includes('oauth2.googleapis.com/token')) {
      const token = signToken(
        { ...validClaims(NOW_MS / 1000), nonce: currentNonce, ...claims },
        { privateKey: pair.privateKey },
      )
      return Response.json({ id_token: token })
    }
    if (target.includes('/oauth2/v3/certs')) return Response.json({ keys: [jwkOf(pair.publicKey, 'k1')] })
    if (target.includes('users.lookupByEmail')) {
      return Response.json(
        slackUser ? { ok: true, user: slackUser } : { ok: false, error: 'users_not_found' },
      )
    }
    return Response.json({})
  }) as typeof fetch
  return { fetcher, calls }
}

function cookieValue(response: Response, name: string): string | undefined {
  const line = response.headers.getSetCookie().find((entry) => entry.startsWith(`${name}=`))
  return line?.split(';')[0]?.slice(name.length + 1)
}

async function signIn(app: ReturnType<typeof googleRoutes>) {
  const start = await app.request('/auth/google/start')
  const location = new URL(start.headers.get('location') as string)
  const nonce = cookieValue(start, 'propolis_google_state') as string
  const state = location.searchParams.get('state') as string
  currentNonce = nonce
  const callback = await app.request(`/registered/callback?code=abc&state=${state}`, {
    headers: { cookie: `propolis_google_state=${nonce}` },
  })
  return { start, location, callback }
}

describe('google sign-in', () => {
  beforeEach(() => {
    openTestDatabase()
  })

  it('redirects to Google with the configured callback, nonce and hosted domain hint', async () => {
    const app = googleRoutes(baseConfig, { google, now: () => NOW_MS, fetch: fakeFetch({}).fetcher })
    const { start, location } = await signIn(app)
    expect(start.status).toBe(302)
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(location.searchParams.get('redirect_uri')).toBe('https://propolis.example.com/registered/callback')
    expect(location.searchParams.get('scope')).toBe('openid email profile')
    expect(location.searchParams.get('hd')).toBe('example.com')
    expect(location.searchParams.get('nonce')).toBeTruthy()
  })

  it('creates an email person and a session when Slack is not configured', async () => {
    const { fetcher, calls } = fakeFetch({ email: 'Ana@Example.com' })
    const app = googleRoutes(baseConfig, { google, now: () => NOW_MS, fetch: fetcher })
    const { callback } = await signIn(app)
    expect(callback.headers.get('location')).toBe('/')
    expect(cookieValue(callback, 'propolis_session')).toBeTruthy()
    expect(getPerson('email:ana@example.com')?.name).toBe('Ana')
    expect(calls.some((url) => url.includes('slack.com'))).toBe(false)
  })

  it('links to the Slack person by email without a user token', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000001', name: 'Old', slackUserToken: 'xoxp-fake' })
    const { fetcher } = fakeFetch(
      {},
      { id: 'U0000000001', profile: { display_name: 'Ana S', image_192: 'https://example.com/a.png' } },
    )
    const app = googleRoutes(
      { ...baseConfig, slack: { botToken: 'xoxb-fake' } },
      { google, now: () => NOW_MS, fetch: fetcher },
    )
    const { callback } = await signIn(app)
    expect(callback.headers.get('location')).toBe('/')
    const person = findPersonBySlackId('U0000000001')
    expect(person?.name).toBe('Ana S')
    expect(person?.email).toBe('ana@example.com')
    expect(person?.slackUserToken).toBe('xoxp-fake')
    expect(getPerson('email:ana@example.com')).toBeUndefined()
  })

  it('falls back to an email person when Slack has no match', async () => {
    const { fetcher } = fakeFetch({})
    const app = googleRoutes(
      { ...baseConfig, slack: { botToken: 'xoxb-fake' } },
      { google, now: () => NOW_MS, fetch: fetcher },
    )
    const { callback } = await signIn(app)
    expect(callback.headers.get('location')).toBe('/')
    expect(getPerson('email:ana@example.com')).toBeDefined()
  })

  it('rejects a domain that is not allowed and creates nothing', async () => {
    const { fetcher } = fakeFetch({ email: 'eve@gmail.com', hd: undefined })
    const app = googleRoutes(baseConfig, { google, now: () => NOW_MS, fetch: fetcher })
    const { callback } = await signIn(app)
    expect(callback.headers.get('location')).toBe('/?auth_error=domain_not_allowed')
    expect(getPerson('email:eve@gmail.com')).toBeUndefined()
    expect(cookieValue(callback, 'propolis_session')).toBeUndefined()
  })

  it('rejects a missing cookie and a token with the wrong nonce', async () => {
    const app = googleRoutes(baseConfig, { google, now: () => NOW_MS, fetch: fakeFetch({}).fetcher })
    const start = await app.request('/auth/google/start')
    const state = new URL(start.headers.get('location') as string).searchParams.get('state')
    const noCookie = await app.request(`/registered/callback?code=abc&state=${state}`)
    expect(noCookie.headers.get('location')).toBe('/?auth_error=invalid_state')

    const wrongNonce = googleRoutes(baseConfig, {
      google,
      now: () => NOW_MS,
      fetch: fakeFetch({ nonce: 'different' }).fetcher,
    })
    const { callback } = await signIn(wrongNonce)
    expect(callback.headers.get('location')).toBe('/?auth_error=invalid_token')
  })

  const appClaims = (claims: Partial<IdTokenClaims> = {}): Partial<IdTokenClaims> => ({
    ...validClaims(NOW_MS / 1000),
    aud: 'app-android',
    iat: NOW_MS / 1000 - 30,
    ...claims,
  })

  async function signInFromApp(
    claims: Partial<IdTokenClaims>,
    options: { returnTo?: string; headers?: Record<string, string>; appClientIds?: string[] } = {},
  ) {
    const app = googleRoutes(baseConfig, {
      google: { ...google, appClientIds: options.appClientIds ?? google.appClientIds },
      now: () => NOW_MS,
      fetch: fakeFetch({}).fetcher,
    })
    const body = new URLSearchParams({ credential: signToken(claims) })
    if (options.returnTo) body.set('return_to', options.returnTo)
    return app.request('/auth/app', { method: 'POST', body, headers: options.headers })
  }

  it.each(['app-android', 'app-ios'])(
    'signs in from the phone app with a token issued to %s',
    async (aud) => {
      const response = await signInFromApp(appClaims({ aud }), {
        returnTo: '/oauth/authorize?client_id=c',
        headers: { 'sec-fetch-site': 'none', origin: 'null' },
      })
      expect(response.status).toBe(303)
      expect(response.headers.get('location')).toBe('/oauth/authorize?client_id=c')
      expect(cookieValue(response, 'propolis_session')).toBeTruthy()
      expect(getPerson('email:ana@example.com')).toBeDefined()
    },
  )

  it.each([
    ['a token of the web client', appClaims({ aud: 'client-id' }), 'invalid_token'],
    ['an old token', appClaims({ iat: NOW_MS / 1000 - 601 }), 'invalid_token'],
    ['a token without the issue time', appClaims({ iat: undefined }), 'invalid_token'],
    ['a token from the future', appClaims({ iat: NOW_MS / 1000 + 120 }), 'invalid_token'],
    ['another company', appClaims({ email: 'eve@other.com', hd: 'other.com' }), 'domain_not_allowed'],
  ])('refuses %s from the phone app', async (_, claims, code) => {
    const response = await signInFromApp(claims, { returnTo: 'https://evil.example.com' })
    expect(response.headers.get('location')).toBe(`/?auth_error=${code}`)
    expect(cookieValue(response, 'propolis_session')).toBeUndefined()
  })

  it.each([{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example.com' }])(
    'refuses a phone sign-in posted by another site: %o',
    async (headers) => {
      const response = await signInFromApp(appClaims(), { headers: headers as Record<string, string> })
      expect(response.status).toBe(403)
      expect(cookieValue(response, 'propolis_session')).toBeUndefined()
    },
  )

  it('keeps the phone sign-in off until its clients are configured', async () => {
    expect((await signInFromApp(appClaims(), { appClientIds: [] })).status).toBe(503)
  })

  it('answers 503 when not configured and reports providers', async () => {
    const disabled = googleRoutes(baseConfig, { google: { ...google, allowedDomains: [] } })
    expect((await disabled.request('/auth/google/start')).status).toBe(503)

    const providers = async (config: Config, enabled: boolean) => {
      const app = authRoutes(config, {
        google: { ...google, allowedDomains: enabled ? ['example.com'] : [] },
      })
      return (await app.request('/providers')).json()
    }
    expect(await providers(baseConfig, true)).toEqual({ slack: false, google: true })
    expect(await providers({ ...baseConfig, slack: { clientId: 'a', clientSecret: 'b' } }, false)).toEqual({
      slack: true,
      google: false,
    })
  })
})
