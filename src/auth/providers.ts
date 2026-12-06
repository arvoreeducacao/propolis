import type { Config } from '../config.js'
import { type GoogleConfig, googleEnabled } from './google.js'

export const AUTH_PROVIDERS = ['slack', 'google'] as const

export type AuthProvider = (typeof AUTH_PROVIDERS)[number]

export type ProviderStatus = Record<AuthProvider, boolean>

export function parseAuthProviders(value: string | undefined): AuthProvider[] | undefined {
  const names = (value ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0)
  if (names.length === 0) return undefined
  const unknown = names.filter((name) => !AUTH_PROVIDERS.includes(name as AuthProvider))
  if (unknown.length > 0) {
    throw new Error(
      `AUTH_PROVIDERS has unknown providers: ${unknown.join(', ')}. Use: ${AUTH_PROVIDERS.join(', ')}`,
    )
  }
  return [...new Set(names as AuthProvider[])]
}

export function slackSignInConfigured(config: Config): boolean {
  return Boolean(config.slack.clientId && config.slack.clientSecret)
}

export function enabledProviders(config: Config, google: GoogleConfig): ProviderStatus {
  const allowed = (provider: AuthProvider) =>
    config.authProviders === undefined || config.authProviders.includes(provider)
  return {
    slack: slackSignInConfigured(config) && allowed('slack'),
    google: googleEnabled(google) && allowed('google'),
  }
}
