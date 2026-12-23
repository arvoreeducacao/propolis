import { type AuthProvider, parseAuthProviders } from './auth/providers.js'

export interface Config {
  port: number
  dataDir: string
  databaseUrl?: string
  databaseIamAuth?: boolean
  databaseIamRegion?: string
  baseUrl: string
  sessionSecret: string
  slack: {
    botToken?: string
    appToken?: string
    clientId?: string
    clientSecret?: string
    teamId?: string
  }
  authProviders?: AuthProvider[]
  bootstrapFile?: string
  phoneNotices?: { url: string; tokenFile: string }
}

function optional(name: string): string | undefined {
  const value = process.env[name]
  return value && value.length > 0 ? value : undefined
}

function phoneNotices(): Config['phoneNotices'] {
  const url = optional('PHONE_NOTICES_URL')
  const tokenFile = optional('PHONE_NOTICES_TOKEN_FILE')
  return url && tokenFile ? { url, tokenFile } : undefined
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? 3000),
    dataDir: process.env.DATA_DIR ?? 'data',
    databaseUrl: optional('DATABASE_URL'),
    databaseIamAuth: optional('DATABASE_IAM_AUTH') === 'true',
    databaseIamRegion:
      optional('DATABASE_IAM_REGION') ?? optional('AWS_REGION') ?? optional('AWS_DEFAULT_REGION'),
    baseUrl: process.env.BASE_URL ?? 'http://localhost:3000',
    sessionSecret: process.env.SESSION_SECRET ?? 'development-only-secret',
    slack: {
      botToken: optional('SLACK_BOT_TOKEN'),
      appToken: optional('SLACK_APP_TOKEN'),
      clientId: optional('SLACK_CLIENT_ID'),
      clientSecret: optional('SLACK_CLIENT_SECRET'),
      teamId: optional('SLACK_TEAM_ID'),
    },
    authProviders: parseAuthProviders(process.env.AUTH_PROVIDERS),
    bootstrapFile: optional('BOOTSTRAP_FILE'),
    phoneNotices: phoneNotices(),
  }
}
