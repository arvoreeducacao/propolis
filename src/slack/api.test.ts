import { describe, expect, it } from 'vitest'
import { createBoltApi } from './api.js'

function apiFor(user: Record<string, unknown> | undefined) {
  return createBoltApi({ users: { info: async () => ({ ok: true, user }) } } as never)
}

describe('slack profile', () => {
  it('marks bot users and Slackbot, and leaves people unmarked', async () => {
    const person = await apiFor({ id: 'U1', name: 'ana', is_bot: false }).fetchProfile('U1')
    expect(person?.name).toBe('ana')
    expect(person?.isBot).toBeUndefined()
    expect((await apiFor({ id: 'U2', name: 'helper', is_bot: true }).fetchProfile('U2'))?.isBot).toBe(true)
    expect(
      (await apiFor({ id: 'USLACKBOT', name: 'slackbot', is_bot: false }).fetchProfile('USLACKBOT'))?.isBot,
    ).toBe(true)
    expect(await apiFor(undefined).fetchProfile('U3')).toBeUndefined()
  })
})
