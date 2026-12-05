import { describe, expect, it } from 'vitest'
import { newNonce, sameNonce, signState, verifyState } from './state.js'

describe('oauth state', () => {
  it('round-trips the nonce', () => {
    const nonce = newNonce()
    const state = signState('secret', nonce, 1_000)
    expect(verifyState('secret', state, 2_000)).toBe(nonce)
  })

  it('rejects a wrong secret, tampering and expiry', () => {
    const state = signState('secret', 'abc', 1_000, 5_000)
    expect(verifyState('other', state, 2_000)).toBeUndefined()
    expect(verifyState('secret', state.replace('abc', 'abd'), 2_000)).toBeUndefined()
    expect(verifyState('secret', state, 7_000)).toBeUndefined()
    expect(verifyState('secret', 'garbage', 2_000)).toBeUndefined()
  })

  it('compares nonces safely', () => {
    expect(sameNonce('a', 'a')).toBe(true)
    expect(sameNonce('a', 'b')).toBe(false)
    expect(sameNonce('a', undefined)).toBe(false)
  })
})
