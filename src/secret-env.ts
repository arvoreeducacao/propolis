export const SECRET_ENV_PREFIXES = {
  agent: 'PROPOLIS_AGENT_',
  intake: 'PROPOLIS_INTAKE_',
  records: 'PROPOLIS_RECORDS_',
  slack: 'PROPOLIS_SLACK_',
  writes: 'PROPOLIS_WRITES_',
} as const

export type SecretEnvKind = keyof typeof SECRET_ENV_PREFIXES

const PATTERNS: Record<SecretEnvKind, RegExp> = {
  agent: new RegExp(`^${SECRET_ENV_PREFIXES.agent}[A-Z0-9_]+$`),
  intake: new RegExp(`^${SECRET_ENV_PREFIXES.intake}[A-Z0-9_]+$`),
  records: new RegExp(`^${SECRET_ENV_PREFIXES.records}[A-Z0-9_]+$`),
  slack: new RegExp(`^${SECRET_ENV_PREFIXES.slack}[A-Z0-9_]+$`),
  writes: new RegExp(`^${SECRET_ENV_PREFIXES.writes}[A-Z0-9_]+$`),
}

export function isSecretEnvName(kind: SecretEnvKind, name: string): boolean {
  return PATTERNS[kind].test(name)
}

export function readSecretEnv(kind: SecretEnvKind, name: string | undefined): string | undefined {
  if (!name || !isSecretEnvName(kind, name)) return undefined
  const value = process.env[name]
  return value && value.length > 0 ? value : undefined
}
