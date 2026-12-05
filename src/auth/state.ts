import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const STATE_TTL_MS = 10 * 60 * 1000

export function newNonce(): string {
  return randomBytes(16).toString('base64url')
}

function signature(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

export function signState(secret: string, nonce: string, nowMs: number, ttlMs = STATE_TTL_MS): string {
  const body = `${nonce}.${nowMs + ttlMs}`
  return `${body}.${signature(secret, body)}`
}

export function verifyState(secret: string, state: string, nowMs: number): string | undefined {
  const parts = state.split('.')
  if (parts.length !== 3) return undefined
  const [nonce, expires, given] = parts as [string, string, string]
  const expected = Buffer.from(signature(secret, `${nonce}.${expires}`))
  const actual = Buffer.from(given)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined
  const expiresAt = Number(expires)
  if (!Number.isFinite(expiresAt) || expiresAt < nowMs) return undefined
  return nonce
}

export function sameNonce(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}
