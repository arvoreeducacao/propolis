import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { openTestDatabase } from '../db/test-database.js'
import { createSession, upsertEmailPerson } from '../domain/people.js'
import { authenticate } from '../mcp/routes.js'
import { createApp } from '../server/app.js'
import { safeNextPath } from './mcp-oauth.js'

const config: Config = {
  port: 3000,
  dataDir: 'data',
  baseUrl: 'https://propolis.example.com',
  sessionSecret: 'test-secret',
  slack: {},
}

const verifier = 'v'.repeat(64)
const challenge = createHash('sha256').update(verifier).digest('base64url')
const redirectUri = 'http://localhost:33418/callback'

async function register(
  app: ReturnType<typeof createApp>,
  body: unknown = { redirect_uris: [redirectUri], client_name: 'Claude Code' },
) {
  return app.request('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function authorizeParams(clientId: string): URLSearchParams {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: 'https://propolis.example.com/mcp',
  })
}

async function signedIn() {
  const person = upsertEmailPerson({ email: 'ana@example.com', name: 'Ana' })
  return { person, cookie: `propolis_session=${createSession(person.id)}` }
}

async function codeFor(app: ReturnType<typeof createApp>, clientId: string, cookie: string): Promise<string> {
  const form = authorizeParams(clientId)
  form.set('decision', 'allow')
  const response = await app.request('/oauth/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie,
      origin: 'https://propolis.example.com',
    },
    body: form.toString(),
  })
  expect(response.status).toBe(303)
  const location = new URL(response.headers.get('location') as string)
  expect(location.searchParams.get('state')).toBe('xyz')
  return location.searchParams.get('code') as string
}

function exchange(
  app: ReturnType<typeof createApp>,
  clientId: string,
  code: string,
  codeVerifier = verifier,
) {
  return app.request('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }).toString(),
  })
}

describe('mcp oauth', () => {
  beforeEach(() => {
    openTestDatabase()
  })

  it('publishes the resource and authorization server metadata', async () => {
    const app = createApp(config)
    const resource = await (await app.request('/.well-known/oauth-protected-resource/mcp')).json()
    expect(resource).toMatchObject({
      resource: 'https://propolis.example.com/mcp',
      authorization_servers: ['https://propolis.example.com'],
    })
    const server = await (await app.request('/.well-known/oauth-authorization-server')).json()
    expect(server).toMatchObject({
      authorization_endpoint: 'https://propolis.example.com/oauth/authorize',
      token_endpoint: 'https://propolis.example.com/oauth/token',
      registration_endpoint: 'https://propolis.example.com/oauth/register',
      code_challenge_methods_supported: ['S256'],
    })
  })

  it('points the mcp 401 at the resource metadata', async () => {
    const response = await createApp(config).request('/mcp', { method: 'POST' })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://propolis.example.com/.well-known/oauth-protected-resource/mcp"',
    )
  })

  it('refuses a redirect that is neither https nor localhost', async () => {
    const response = await register(createApp(config), { redirect_uris: ['http://evil.example.com/cb'] })
    expect(response.status).toBe(400)
  })

  it('sends a signed out person to google and back to the consent', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const response = await app.request(`/oauth/authorize?${authorizeParams(client_id)}`)
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') as string, 'https://propolis.example.com')
    expect(location.pathname).toBe('/auth/google/start')
    expect(safeNextPath(location.searchParams.get('next') ?? undefined)).toMatch(/^\/oauth\/authorize\?/)
  })

  it('shows the consent with the client and the person', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const { cookie } = await signedIn()
    const response = await app.request(`/oauth/authorize?${authorizeParams(client_id)}`, {
      headers: { cookie },
    })
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('Claude Code')
    expect(html).toContain('Ana')
  })

  it('trades a code for a token that the mcp accepts as the person', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const { person, cookie } = await signedIn()
    const code = await codeFor(app, client_id, cookie)
    const response = await exchange(app, client_id, code)
    expect(response.status).toBe(200)
    const { access_token } = (await response.json()) as { access_token: string }
    const auth = authenticate(`Bearer ${access_token}`, new Headers())
    expect(auth?.actor).toEqual({ personId: person.id, name: 'Ana' })
  })

  it('refuses a code used twice or a wrong verifier', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const { cookie } = await signedIn()
    const code = await codeFor(app, client_id, cookie)
    expect((await exchange(app, client_id, code, 'w'.repeat(64))).status).toBe(400)
    const again = await codeFor(app, client_id, cookie)
    expect((await exchange(app, client_id, again)).status).toBe(200)
    expect((await exchange(app, client_id, again)).status).toBe(400)
  })

  it('sends the person back with access_denied when they decline', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const { cookie } = await signedIn()
    const form = authorizeParams(client_id)
    form.set('decision', 'deny')
    const response = await app.request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: form.toString(),
    })
    expect(new URL(response.headers.get('location') as string).searchParams.get('error')).toBe(
      'access_denied',
    )
  })

  it('refuses a decision posted from another site', async () => {
    const app = createApp(config)
    const { client_id } = (await (await register(app)).json()) as { client_id: string }
    const { cookie } = await signedIn()
    const form = authorizeParams(client_id)
    form.set('decision', 'allow')
    const response = await app.request('/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie,
        origin: 'https://evil.example.com',
      },
      body: form.toString(),
    })
    expect(response.status).toBe(403)
  })

  it('rejects a token that was never issued', () => {
    expect(authenticate('Bearer pmo_not-a-real-token', new Headers())).toBeUndefined()
  })
})
