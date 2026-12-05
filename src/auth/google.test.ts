import { describe, expect, it } from 'vitest'
import {
  IdTokenError,
  domainAllowed,
  googleEnabled,
  loadGoogleConfig,
  normalizeCallbackPath,
  parseAllowedDomains,
  verifyIdToken,
} from './google.js'
import { jwkOf, other, pair, signToken, validClaims } from './google-fixtures.js'

const NOW = 1_800_000_000
const options = {
  keys: [jwkOf(pair.publicKey, 'k1')],
  clientId: 'client-id',
  allowedDomains: ['example.com'],
  nowSeconds: NOW,
  nonce: 'n1',
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof IdTokenError ? error.code : 'other'
  }
  return undefined
}

describe('verifyIdToken', () => {
  it('accepts a valid token', () => {
    const claims = verifyIdToken(signToken(validClaims(NOW)), options)
    expect(claims.email).toBe('ana@example.com')
  })

  it('accepts an audience list and the bare issuer', () => {
    const token = signToken({ ...validClaims(NOW), aud: ['other', 'client-id'], iss: 'accounts.google.com' })
    expect(verifyIdToken(token, options).aud).toEqual(['other', 'client-id'])
  })

  it('rejects a bad signature and an unknown key', () => {
    expect(
      codeOf(() => verifyIdToken(signToken(validClaims(NOW), { privateKey: other.privateKey }), options)),
    ).toBe('bad_signature')
    expect(codeOf(() => verifyIdToken(signToken(validClaims(NOW), { kid: 'missing' }), options))).toBe(
      'unknown_key',
    )
  })

  it('rejects tampered payloads', () => {
    const [header, , signature] = signToken(validClaims(NOW)).split('.')
    const forged = Buffer.from(JSON.stringify({ ...validClaims(NOW), email: 'eve@example.com' })).toString(
      'base64url',
    )
    expect(codeOf(() => verifyIdToken(`${header}.${forged}.${signature}`, options))).toBe('bad_signature')
  })

  it('rejects other algorithms and malformed tokens', () => {
    expect(codeOf(() => verifyIdToken(signToken(validClaims(NOW), { alg: 'HS256' }), options))).toBe(
      'unsupported_algorithm',
    )
    expect(codeOf(() => verifyIdToken('a.b', options))).toBe('malformed')
    expect(codeOf(() => verifyIdToken('a.b.c', options))).toBe('malformed')
  })

  it('rejects wrong issuer, audience and expired tokens', () => {
    expect(
      codeOf(() =>
        verifyIdToken(signToken({ ...validClaims(NOW), iss: 'https://evil.example.com' }), options),
      ),
    ).toBe('bad_issuer')
    expect(
      codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), aud: 'someone-else' }), options)),
    ).toBe('bad_audience')
    expect(codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), exp: NOW - 120 }), options))).toBe(
      'expired',
    )
  })

  it('rejects unverified emails and a wrong nonce', () => {
    expect(
      codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), email_verified: false }), options)),
    ).toBe('email_not_verified')
    expect(
      codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), email_verified: undefined }), options)),
    ).toBe('email_not_verified')
    expect(codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), nonce: 'n2' }), options))).toBe(
      'bad_nonce',
    )
  })

  it('enforces the allowed domains on the email and the hd claim', () => {
    expect(
      codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), email: 'ana@gmail.com' }), options)),
    ).toBe('domain_not_allowed')
    expect(codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), hd: undefined }), options))).toBe(
      'domain_not_allowed',
    )
    expect(codeOf(() => verifyIdToken(signToken({ ...validClaims(NOW), hd: 'other.com' }), options))).toBe(
      'domain_not_allowed',
    )
    expect(codeOf(() => verifyIdToken(signToken(validClaims(NOW)), { ...options, allowedDomains: [] }))).toBe(
      'domain_not_allowed',
    )
  })
})

describe('google config', () => {
  it('parses the domain list and the callback path', () => {
    expect(parseAllowedDomains(' Example.com, @team.example.org ,, ')).toEqual([
      'example.com',
      'team.example.org',
    ])
    expect(parseAllowedDomains(undefined)).toEqual([])
    expect(normalizeCallbackPath(undefined)).toBe('/auth/google/callback')
    expect(normalizeCallbackPath('api/callback')).toBe('/api/callback')
  })

  it('is enabled only with credentials and at least one allowed domain', () => {
    const env = {
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      GOOGLE_ALLOWED_DOMAINS: 'example.com',
    }
    expect(googleEnabled(loadGoogleConfig(env))).toBe(true)
    expect(googleEnabled(loadGoogleConfig({ ...env, GOOGLE_ALLOWED_DOMAINS: '' }))).toBe(false)
    expect(googleEnabled(loadGoogleConfig({ ...env, GOOGLE_CLIENT_SECRET: '' }))).toBe(false)
  })

  it('checks domains against email and hd', () => {
    expect(domainAllowed({ email: 'a@Example.com', hd: 'example.com' }, ['example.com'])).toBe(true)
    expect(domainAllowed({ email: 'a@example.com' }, ['example.com'])).toBe(false)
  })
})
