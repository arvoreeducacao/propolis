import { createSign, generateKeyPairSync } from 'node:crypto'
import type { IdTokenClaims, Jwk } from './google.js'

export const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
export const other = generateKeyPairSync('rsa', { modulusLength: 2048 })

export function jwkOf(publicKey: typeof pair.publicKey, kid: string): Jwk {
  return { ...(publicKey.export({ format: 'jwk' }) as Jwk), kid, alg: 'RS256' }
}

export function signToken(
  claims: Partial<IdTokenClaims>,
  options: { kid?: string; alg?: string; privateKey?: typeof pair.privateKey } = {},
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: options.alg ?? 'RS256', kid: options.kid ?? 'k1' }),
  ).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(options.privateKey ?? pair.privateKey)
    .toString('base64url')
  return `${header}.${payload}.${signature}`
}

export const validClaims = (nowSeconds: number): IdTokenClaims => ({
  iss: 'https://accounts.google.com',
  aud: 'client-id',
  exp: nowSeconds + 3600,
  email: 'ana@example.com',
  email_verified: true,
  hd: 'example.com',
  name: 'Ana',
  nonce: 'n1',
})
