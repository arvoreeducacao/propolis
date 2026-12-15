import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { Config } from '../config.js'
import { database } from '../db/database.js'
import { getPerson } from '../domain/people.js'
import type { Person } from '../domain/types.js'
import { currentPerson } from './session.js'

export const MCP_PATH = '/mcp'
export const AUTHORIZE_PATH = '/oauth/authorize'
export const TOKEN_PATH = '/oauth/token'
export const REGISTER_PATH = '/oauth/register'
export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource'
export const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server'

export const AUTHORIZATION_CODE_SECONDS = 60

const KEY_LABEL = 'propolis-mcp-oauth-client'
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const MAX_REDIRECT_URIS = 5
const MAX_REDIRECT_URI_CHARS = 512
const MAX_CLIENT_NAME_CHARS = 80
const MAX_CLIENT_ID_CHARS = 4096
const MAX_STATE_CHARS = 1024
const MAX_BODY_CHARS = 16 * 1024
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/
const CONTROL_CHARACTERS = /\p{Cc}/gu
const TOKEN_PREFIX = 'pmo_'

export interface OAuthClient {
  name: string
  redirectUris: string[]
}

export interface AuthorizationRequest {
  clientId: string
  client: OAuthClient
  redirectUri: string
  codeChallenge: string
  state: string | null
}

export interface OAuthOutcome {
  status: 200 | 201 | 400
  body: Record<string, unknown>
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

export function clientKey(secret: string): Buffer {
  return createHmac('sha256', secret).update(KEY_LABEL).digest()
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url')
}

export function isAllowedRedirectUri(raw: string): boolean {
  if (raw.length > MAX_REDIRECT_URI_CHARS || raw.includes('#')) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

export function signClientId(client: OAuthClient, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify({ n: client.name, r: client.redirectUris })).toString(
    'base64url',
  )
  return `${payload}.${sign(key, payload)}`
}

export function verifyClientId(clientId: string | null | undefined, key: Buffer): OAuthClient | undefined {
  if (!clientId || clientId.length > MAX_CLIENT_ID_CHARS) return undefined
  const parts = clientId.split('.')
  if (parts.length !== 2) return undefined
  const [payload, given] = parts as [string, string]
  const expected = Buffer.from(sign(key, payload))
  const received = Buffer.from(given)
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return undefined
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      n?: unknown
      r?: unknown
    }
    if (typeof decoded.n !== 'string' || !Array.isArray(decoded.r)) return undefined
    if (!decoded.r.every((uri): uri is string => typeof uri === 'string')) return undefined
    return { name: decoded.n, redirectUris: decoded.r }
  } catch {
    return undefined
  }
}

function invalid(error: string, description: string): OAuthOutcome {
  return { status: 400, body: { error, error_description: description } }
}

function listIncludes(value: unknown, required: string): boolean {
  return value === undefined || (Array.isArray(value) && value.includes(required))
}

export function registerClient(metadata: unknown, key: Buffer, nowMs: number): OAuthOutcome {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return invalid('invalid_client_metadata', 'The body must be a JSON object.')
  }
  const fields = metadata as Record<string, unknown>
  const redirectUris = fields.redirect_uris
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    return invalid('invalid_redirect_uri', `Send 1 to ${MAX_REDIRECT_URIS} redirect_uris.`)
  }
  if (!redirectUris.every((uri): uri is string => typeof uri === 'string' && isAllowedRedirectUri(uri))) {
    return invalid('invalid_redirect_uri', 'Every redirect_uri must be https, or http on localhost.')
  }
  if (
    !listIncludes(fields.grant_types, 'authorization_code') ||
    !listIncludes(fields.response_types, 'code')
  ) {
    return invalid('invalid_client_metadata', 'Only authorization_code with response_type code is supported.')
  }
  const asked =
    typeof fields.client_name === 'string' ? fields.client_name.replace(CONTROL_CHARACTERS, '').trim() : ''
  const name = (asked || new URL(redirectUris[0] as string).host).slice(0, MAX_CLIENT_NAME_CHARS)
  return {
    status: 201,
    body: {
      client_id: signClientId({ name, redirectUris }, key),
      client_id_issued_at: Math.floor(nowMs / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  }
}

export function parseAuthorizationRequest(
  params: URLSearchParams,
  key: Buffer,
  resource: string,
): AuthorizationRequest | undefined {
  if (params.get('response_type') !== 'code') return undefined
  const clientId = params.get('client_id')
  const client = verifyClientId(clientId, key)
  if (!clientId || !client) return undefined
  const redirectUri = params.get('redirect_uri')
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) return undefined
  const codeChallenge = params.get('code_challenge')
  if (!codeChallenge || !CODE_CHALLENGE_PATTERN.test(codeChallenge)) return undefined
  if (params.get('code_challenge_method') !== 'S256') return undefined
  const state = params.get('state')
  if (state !== null && state.length > MAX_STATE_CHARS) return undefined
  const asked = params.get('resource')
  if (asked !== null && asked !== resource) return undefined
  return { clientId, client, redirectUri, codeChallenge, state }
}

export function matchesCodeChallenge(verifier: string, challenge: string): boolean {
  if (!CODE_VERIFIER_PATTERN.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

export function redirectWith(redirectUri: string, values: Record<string, string | null>): string {
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries(values)) {
    if (value !== null) url.searchParams.set(name, value)
  }
  return url.toString()
}

export function issueAuthorizationCode(
  personId: string,
  request: AuthorizationRequest,
  nowMs: number,
): string {
  const db = database()
  db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(new Date(nowMs).toISOString())
  const code = randomBytes(32).toString('base64url')
  db.prepare(
    'INSERT INTO oauth_codes (code_hash, person_id, client_name, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    hash(code),
    personId,
    request.client.name,
    request.redirectUri,
    request.codeChallenge,
    new Date(nowMs + AUTHORIZATION_CODE_SECONDS * 1000).toISOString(),
  )
  return code
}

function redeemCode(
  code: string,
  nowMs: number,
): { personId: string; clientName: string; redirectUri: string; codeChallenge: string } | undefined {
  const db = database()
  const now = new Date(nowMs).toISOString()
  return db.transaction(() => {
    const row = db
      .prepare(
        'SELECT person_id, client_name, redirect_uri, code_challenge FROM oauth_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?',
      )
      .get(hash(code), now) as
      | { person_id: string; client_name: string; redirect_uri: string; code_challenge: string }
      | undefined
    if (!row) return undefined
    const used = db
      .prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
      .run(now, hash(code))
    if (used.changes !== 1) return undefined
    return {
      personId: row.person_id,
      clientName: row.client_name,
      redirectUri: row.redirect_uri,
      codeChallenge: row.code_challenge,
    }
  })
}

function issueAccessToken(personId: string, clientName: string, nowMs: number): string {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
  database()
    .prepare(
      'INSERT INTO oauth_tokens (id, token_hash, person_id, client_name, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(randomUUID(), hash(token), personId, clientName, new Date(nowMs).toISOString())
  return token
}

export function exchangeAuthorizationCode(
  params: URLSearchParams,
  key: Buffer,
  resource: string,
  nowMs: number,
): OAuthOutcome {
  if (params.get('grant_type') !== 'authorization_code') {
    return invalid('unsupported_grant_type', 'Only authorization_code is supported.')
  }
  const client = verifyClientId(params.get('client_id'), key)
  if (!client) return invalid('invalid_client', 'This client is not registered here.')
  const code = params.get('code')
  const redirectUri = params.get('redirect_uri')
  const verifier = params.get('code_verifier')
  if (!code || !redirectUri || !verifier) {
    return invalid('invalid_request', 'code, redirect_uri and code_verifier are required.')
  }
  const asked = params.get('resource')
  if (asked !== null && asked !== resource) return invalid('invalid_target', 'Tokens are only for this MCP.')
  const redeemed = redeemCode(code, nowMs)
  if (
    !redeemed ||
    redeemed.redirectUri !== redirectUri ||
    redeemed.clientName !== client.name ||
    !client.redirectUris.includes(redirectUri) ||
    !matchesCodeChallenge(verifier, redeemed.codeChallenge)
  ) {
    return invalid('invalid_grant', 'The code expired, was already used or belongs to another client.')
  }
  return {
    status: 200,
    body: { access_token: issueAccessToken(redeemed.personId, client.name, nowMs), token_type: 'Bearer' },
  }
}

export function personForAccessToken(token: string): Person | undefined {
  if (!token.startsWith(TOKEN_PREFIX)) return undefined
  const row = database()
    .prepare('SELECT person_id FROM oauth_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .get(hash(token)) as { person_id: string } | undefined
  return row ? getPerson(row.person_id) : undefined
}

export function protectedResourceMetadata(baseUrl: string): Record<string, unknown> {
  return {
    resource: `${baseUrl}${MCP_PATH}`,
    authorization_servers: [baseUrl],
    bearer_methods_supported: ['header'],
    resource_name: 'Propolis',
  }
}

export function authorizationServerMetadata(baseUrl: string): Record<string, unknown> {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}${AUTHORIZE_PATH}`,
    token_endpoint: `${baseUrl}${TOKEN_PATH}`,
    registration_endpoint: `${baseUrl}${REGISTER_PATH}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  }
}

export function bearerChallenge(baseUrl: string): string {
  return `Bearer realm="propolis", resource_metadata="${baseUrl}${PROTECTED_RESOURCE_PATH}${MCP_PATH}"`
}

const COPY = {
  'pt-BR': {
    title: 'Autorizar acesso ao Própolis',
    body: (client: string, person: string) =>
      `${client} quer usar o Própolis em seu nome, ${person}. Ele vai ler e mexer nos pedidos como você.`,
    allow: 'Autorizar',
    deny: 'Recusar',
    invalid: 'Este pedido de autorização não vale. Volte ao app e tente de novo.',
  },
  en: {
    title: 'Authorize access to Propolis',
    body: (client: string, person: string) =>
      `${client} wants to use Propolis on your behalf, ${person}. It will read and change requests as you.`,
    allow: 'Authorize',
    deny: 'Decline',
    invalid: 'This authorization request is not valid. Go back to the app and try again.',
  },
}

function copy() {
  return process.env.LOCALE === 'pt-BR' ? COPY['pt-BR'] : COPY.en
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function page(body: string): string {
  const text = copy()
  return `<!doctype html><html lang="${process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(text.title)}</title><style>body{font-family:system-ui,sans-serif;background:#faf7f2;color:#1f2933;display:grid;place-items:center;min-height:100vh;margin:0}main{background:#fff;border-radius:16px;padding:32px;max-width:420px;box-shadow:0 2px 12px rgba(0,0,0,.08)}h1{font-size:20px;margin:0 0 12px}p{line-height:1.5}form{display:flex;gap:12px;margin-top:24px}button{font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #c9ced6;background:#fff;cursor:pointer}button[value=allow]{background:#1f2933;color:#fff;border-color:#1f2933}</style></head><body><main><h1>${escapeHtml(text.title)}</h1>${body}</main></body></html>`
}

function consentPage(request: AuthorizationRequest, params: URLSearchParams, person: Person): string {
  const text = copy()
  const hidden = [...params.entries()]
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join('')
  return page(
    `<p>${escapeHtml(text.body(request.client.name, person.name))}</p><form method="post" action="${AUTHORIZE_PATH}">${hidden}<button type="submit" name="decision" value="deny">${escapeHtml(text.deny)}</button><button type="submit" name="decision" value="allow">${escapeHtml(text.allow)}</button></form>`,
  )
}

async function readForm(c: Context): Promise<URLSearchParams | undefined> {
  const raw = await c.req.text()
  if (raw.length > MAX_BODY_CHARS) return undefined
  return new URLSearchParams(raw)
}

export function mcpOAuthRoutes(config: Config, now: () => number = Date.now): Hono {
  const app = new Hono()
  const baseUrl = trimSlash(config.baseUrl)
  const resource = `${baseUrl}${MCP_PATH}`
  const key = clientKey(config.sessionSecret)
  const noStore = { 'cache-control': 'no-store' }

  app.get(PROTECTED_RESOURCE_PATH, (c) => c.json(protectedResourceMetadata(baseUrl)))
  app.get(`${PROTECTED_RESOURCE_PATH}${MCP_PATH}`, (c) => c.json(protectedResourceMetadata(baseUrl)))
  app.get(AUTHORIZATION_SERVER_PATH, (c) => c.json(authorizationServerMetadata(baseUrl)))

  app.post(REGISTER_PATH, async (c) => {
    const raw = await c.req.text()
    if (raw.length > MAX_BODY_CHARS) return c.json({ error: 'invalid_client_metadata' }, 400)
    let metadata: unknown
    try {
      metadata = JSON.parse(raw)
    } catch {
      return c.json(
        { error: 'invalid_client_metadata', error_description: 'The body is not valid JSON.' },
        400,
      )
    }
    const outcome = registerClient(metadata, key, now())
    return c.json(outcome.body, outcome.status, noStore)
  })

  app.post(TOKEN_PATH, async (c) => {
    if (!(c.req.header('content-type') ?? '').startsWith('application/x-www-form-urlencoded')) {
      return c.json(
        { error: 'invalid_request', error_description: 'Send application/x-www-form-urlencoded.' },
        400,
      )
    }
    const form = await readForm(c)
    if (!form) return c.json({ error: 'invalid_request' }, 400)
    const outcome = exchangeAuthorizationCode(form, key, resource, now())
    return c.json(outcome.body, outcome.status, noStore)
  })

  app.get(AUTHORIZE_PATH, (c) => {
    const params = new URL(c.req.url).searchParams
    const request = parseAuthorizationRequest(params, key, resource)
    if (!request) return c.html(page(`<p>${escapeHtml(copy().invalid)}</p>`), 400)
    const person = currentPerson(c)
    if (!person) {
      const next = `${AUTHORIZE_PATH}?${params.toString()}`
      return c.redirect(`/auth/google/start?next=${encodeURIComponent(next)}`)
    }
    return c.html(consentPage(request, params, person), 200, { ...noStore, 'x-frame-options': 'DENY' })
  })

  app.post(AUTHORIZE_PATH, async (c) => {
    const origin = c.req.header('origin')
    if (origin && trimSlash(origin) !== baseUrl) return c.text('forbidden', 403)
    const person = currentPerson(c)
    if (!person) return c.text('unauthenticated', 401)
    const form = await readForm(c)
    const request = form ? parseAuthorizationRequest(form, key, resource) : undefined
    if (!(form && request)) return c.html(page(`<p>${escapeHtml(copy().invalid)}</p>`), 400)
    if (form.get('decision') !== 'allow') {
      return c.redirect(
        redirectWith(request.redirectUri, { error: 'access_denied', state: request.state }),
        303,
      )
    }
    const code = issueAuthorizationCode(person.id, request, now())
    return c.redirect(redirectWith(request.redirectUri, { code, state: request.state }), 303)
  })

  return app
}

export function safeNextPath(next: string | undefined): string | undefined {
  if (!next?.startsWith(`${AUTHORIZE_PATH}?`)) return undefined
  return next.length > MAX_BODY_CHARS ? undefined : next
}
