import { createPublicKey, verify } from 'node:crypto'

export interface GoogleConfig {
  clientId?: string
  clientSecret?: string
  allowedDomains: string[]
  callbackPath: string
  appClientIds?: string[]
}

export interface Jwk {
  kid?: string
  kty: string
  n?: string
  e?: string
  alg?: string
}

export interface IdTokenClaims {
  iss: string
  aud: string | string[]
  exp: number
  iat?: number
  email?: string
  email_verified?: boolean | string
  hd?: string
  name?: string
  picture?: string
  nonce?: string
}

export type TokenErrorCode =
  | 'malformed'
  | 'unsupported_algorithm'
  | 'unknown_key'
  | 'bad_signature'
  | 'bad_issuer'
  | 'bad_audience'
  | 'expired'
  | 'too_old'
  | 'email_not_verified'
  | 'bad_nonce'
  | 'domain_not_allowed'

export class IdTokenError extends Error {
  constructor(readonly code: TokenErrorCode) {
    super(code)
  }
}

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
const CLOCK_SKEW_SECONDS = 60

export function parseAllowedDomains(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
    .filter((domain) => domain.length > 0)
}

export function parseClientIds(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
}

export function normalizeCallbackPath(value: string | undefined): string {
  const path = (value ?? '').trim()
  if (path.length === 0) return '/auth/google/callback'
  return path.startsWith('/') ? path : `/${path}`
}

export function loadGoogleConfig(env: Record<string, string | undefined> = process.env): GoogleConfig {
  return {
    clientId: env.GOOGLE_CLIENT_ID || undefined,
    clientSecret: env.GOOGLE_CLIENT_SECRET || undefined,
    allowedDomains: parseAllowedDomains(env.GOOGLE_ALLOWED_DOMAINS),
    callbackPath: normalizeCallbackPath(env.GOOGLE_CALLBACK_PATH),
    appClientIds: parseClientIds(env.GOOGLE_APP_CLIENT_IDS),
  }
}

export function googleEnabled(config: GoogleConfig): boolean {
  return Boolean(config.clientId && config.clientSecret && config.allowedDomains.length > 0)
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase()
}

export function domainAllowed(claims: Pick<IdTokenClaims, 'email' | 'hd'>, allowed: string[]): boolean {
  if (allowed.length === 0 || !claims.email) return false
  const hostedDomain = claims.hd?.toLowerCase()
  return (
    allowed.includes(emailDomain(claims.email)) &&
    hostedDomain !== undefined &&
    allowed.includes(hostedDomain)
  )
}

function decodeSegment(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
  } catch {
    throw new IdTokenError('malformed')
  }
}

export interface VerifyOptions {
  keys: Jwk[]
  clientId: string | readonly string[]
  allowedDomains: string[]
  nowSeconds: number
  nonce?: string
  maxAgeSeconds?: number
}

export function verifyIdToken(idToken: string, options: VerifyOptions): IdTokenClaims {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new IdTokenError('malformed')
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
  const header = decodeSegment(headerPart) as { alg?: string; kid?: string }
  if (header.alg !== 'RS256') throw new IdTokenError('unsupported_algorithm')
  const jwk = options.keys.find((key) => key.kty === 'RSA' && key.kid === header.kid)
  if (!jwk) throw new IdTokenError('unknown_key')
  let valid = false
  try {
    const key = createPublicKey({ key: jwk as never, format: 'jwk' })
    valid = verify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      key,
      Buffer.from(signaturePart, 'base64url'),
    )
  } catch {
    valid = false
  }
  if (!valid) throw new IdTokenError('bad_signature')

  const claims = decodeSegment(payloadPart) as IdTokenClaims
  if (!ISSUERS.has(claims.iss)) throw new IdTokenError('bad_issuer')
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const accepted = typeof options.clientId === 'string' ? [options.clientId] : options.clientId
  if (!audiences.some((audience) => accepted.includes(audience))) throw new IdTokenError('bad_audience')
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < options.nowSeconds) {
    throw new IdTokenError('expired')
  }
  if (options.maxAgeSeconds !== undefined) {
    const issuedAt = claims.iat
    if (typeof issuedAt !== 'number' || options.nowSeconds - issuedAt > options.maxAgeSeconds) {
      throw new IdTokenError('too_old')
    }
    if (issuedAt - options.nowSeconds > CLOCK_SKEW_SECONDS) throw new IdTokenError('not_yet_valid')
  }
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new IdTokenError('email_not_verified')
  }
  if (!claims.email) throw new IdTokenError('email_not_verified')
  if (options.nonce !== undefined && claims.nonce !== options.nonce) throw new IdTokenError('bad_nonce')
  if (!domainAllowed(claims, options.allowedDomains)) throw new IdTokenError('domain_not_allowed')
  return claims
}
