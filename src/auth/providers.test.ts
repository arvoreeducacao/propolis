import { describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { enabledProviders, parseAuthProviders } from './providers.js'

const google = {
  clientId: 'id',
  clientSecret: 'secret',
  allowedDomains: ['example.com'],
  callbackPath: '/auth/google/callback',
}

function config(authProviders?: ('slack' | 'google')[]): Config {
  return {
    slack: { clientId: 'slack-id', clientSecret: 'slack-secret' },
    authProviders,
  } as unknown as Config
}

describe('auth providers', () => {
  it('parses the list and rejects unknown names', () => {
    expect(parseAuthProviders(undefined)).toBeUndefined()
    expect(parseAuthProviders(' Google , google')).toEqual(['google'])
    expect(() => parseAuthProviders('github')).toThrow(/unknown providers/)
  })

  it('enables every configured provider by default', () => {
    expect(enabledProviders(config(), google as never)).toEqual({ slack: true, google: true })
  })

  it('turns off providers left out of the list', () => {
    expect(enabledProviders(config(['google']), google as never)).toEqual({ slack: false, google: true })
  })
})
