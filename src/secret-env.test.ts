import { afterEach, describe, expect, it } from 'vitest'
import { isSecretEnvName, readSecretEnv } from './secret-env.js'

const names = ['PROPOLIS_AGENT_TECH_TOKEN', 'PROPOLIS_SLACK_TECH_BOT_TOKEN', 'SESSION_SECRET_FOR_TEST']

describe('secret env names', () => {
  afterEach(() => {
    for (const name of names) delete process.env[name]
  })

  it('accepts only names with the prefix of their kind', () => {
    expect(isSecretEnvName('agent', 'PROPOLIS_AGENT_TECH_TOKEN')).toBe(true)
    expect(isSecretEnvName('intake', 'PROPOLIS_INTAKE_CRM_TOKEN')).toBe(true)
    expect(isSecretEnvName('slack', 'PROPOLIS_SLACK_TI_BOT_TOKEN')).toBe(true)
    expect(isSecretEnvName('agent', 'PROPOLIS_AGENT_')).toBe(false)
    expect(isSecretEnvName('agent', 'SESSION_SECRET')).toBe(false)
    expect(isSecretEnvName('agent', 'SLACK_BOT_TOKEN')).toBe(false)
    expect(isSecretEnvName('agent', 'PROPOLIS_SLACK_TI_BOT_TOKEN')).toBe(false)
    expect(isSecretEnvName('slack', 'PROPOLIS_AGENT_TECH_TOKEN')).toBe(false)
    expect(isSecretEnvName('agent', 'propolis_agent_tech_token')).toBe(false)
  })

  it('reads a value only through a name of the right kind', () => {
    process.env.PROPOLIS_AGENT_TECH_TOKEN = 'agent-token'
    process.env.PROPOLIS_SLACK_TECH_BOT_TOKEN = 'xoxb-board'
    process.env.SESSION_SECRET_FOR_TEST = 'session'
    expect(readSecretEnv('agent', 'PROPOLIS_AGENT_TECH_TOKEN')).toBe('agent-token')
    expect(readSecretEnv('agent', 'PROPOLIS_SLACK_TECH_BOT_TOKEN')).toBeUndefined()
    expect(readSecretEnv('slack', 'PROPOLIS_SLACK_TECH_BOT_TOKEN')).toBe('xoxb-board')
    expect(readSecretEnv('agent', 'SESSION_SECRET_FOR_TEST')).toBeUndefined()
    expect(readSecretEnv('agent', undefined)).toBeUndefined()
    process.env.PROPOLIS_AGENT_TECH_TOKEN = ''
    expect(readSecretEnv('agent', 'PROPOLIS_AGENT_TECH_TOKEN')).toBeUndefined()
  })
})
