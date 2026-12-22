import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import {
  getPerson,
  listPeople,
  needsProfile,
  upsertEmailPerson,
  upsertSlackPerson,
} from '../domain/people.js'
import type { SlackApi } from './api.js'
import { createDirectory, slackErrorCode } from './directory.js'

function fakeApi(overrides: Partial<SlackApi> = {}) {
  const calls = { profile: [] as string[], channels: 0, members: 0 }
  const api: SlackApi = {
    async postMessage() {
      return '1.1'
    },
    async openDirectMessage() {
      return undefined
    },
    async fetchProfile(userId) {
      calls.profile.push(userId)
      return { name: `Name ${userId}`, avatarUrl: `https://img.example.com/${userId}.png` }
    },
    async listChannels() {
      calls.channels += 1
      return [
        { id: 'C0000000002', name: 'support', isPrivate: false, isMember: true },
        { id: 'C0000000001', name: 'ask-tech', isPrivate: false, isMember: false },
      ]
    },
    async listMembers() {
      calls.members += 1
      return [{ slackUserId: 'U0000000007', name: 'Rui Batista' }]
    },
    ...overrides,
  }
  return { api, calls }
}

describe('slack directory', () => {
  beforeEach(() => {
    openTestDatabase()
  })

  it('stores name and photo for an unknown Slack person and for one named after the id', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000002', name: 'U0000000002' })
    upsertSlackPerson({ slackUserId: 'U0000000003', name: 'Joana Prado' })
    const { api, calls } = fakeApi()
    const directory = createDirectory(api)
    const people = await directory.resolve(['slack:U0000000001', 'slack:U0000000002', 'slack:U0000000003'])
    expect(people.map((person) => person.name)).toEqual([
      'Name U0000000001',
      'Name U0000000002',
      'Joana Prado',
    ])
    expect(getPerson('slack:U0000000001')?.avatarUrl).toBe('https://img.example.com/U0000000001.png')
    expect(calls.profile).toEqual(['U0000000001', 'U0000000002'])
  })

  it('fills a missing or old photo from the member list in one call', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000003', name: 'Joana Prado' })
    upsertEmailPerson({ email: 'rui@example.com', name: 'Rui Batista' })
    const { api, calls } = fakeApi({
      async listMembers() {
        calls.members += 1
        return [
          { slackUserId: 'U0000000003', name: 'Joana Prado', avatarUrl: 'https://img.example.com/3.png' },
          {
            slackUserId: 'U0000000007',
            name: 'Rui',
            email: 'Rui@example.com',
            avatarUrl: 'https://img.example.com/7.png',
          },
        ]
      },
    })
    await createDirectory(api).sweep()
    expect(listPeople().map((person) => person.avatarUrl)).toEqual([
      'https://img.example.com/3.png',
      'https://img.example.com/7.png',
    ])
    expect(calls).toMatchObject({ profile: [], members: 1 })
  })

  it('keeps an unknown person addressable when Slack does not answer', async () => {
    const { api } = fakeApi({
      async fetchProfile() {
        throw Object.assign(new Error('An API error occurred: user_not_found'), {
          data: { error: 'user_not_found' },
        })
      },
    })
    const people = await createDirectory(api).resolve(['slack:U0000000009', 'email:someone@example.com'])
    expect(people).toHaveLength(1)
    expect(getPerson('slack:U0000000009')?.name).toBe('U0000000009')
    expect(needsProfile(getPerson('slack:U0000000009'))).toBe(true)
  })

  it('sweeps nameless people and rotation members that are not stored yet', async () => {
    upsertSlackPerson({ slackUserId: 'U0000000004', name: 'U0000000004' })
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: { rotation: [{ personId: 'slack:U0000000005' }] },
    })
    const { api } = fakeApi()
    expect(await createDirectory(api).sweep()).toBe(2)
    expect(getPerson('slack:U0000000005')?.name).toBe('Name U0000000005')
    expect(getPerson('slack:U0000000004')?.name).toBe('Name U0000000004')
  })

  it('caches channels and members and sorts them by name', async () => {
    let clock = 0
    const { api, calls } = fakeApi()
    const directory = createDirectory(api, () => clock)
    const first = await directory.channels()
    await directory.channels()
    expect(first.map((channel) => channel.name)).toEqual(['ask-tech', 'support'])
    expect(calls.channels).toBe(1)
    clock = 6 * 60_000
    await directory.channels()
    expect(calls.channels).toBe(2)
    await Promise.all([directory.members(), directory.members()])
    expect(calls.members).toBe(1)
  })

  it('serves the last list when Slack fails after a success', async () => {
    let clock = 0
    let fail = false
    const { api } = fakeApi()
    const listChannels = api.listChannels?.bind(api)
    api.listChannels = async () => {
      if (fail) throw Object.assign(new Error('ratelimited'), { data: { error: 'ratelimited' } })
      return listChannels ? listChannels() : []
    }
    const directory = createDirectory(api, () => clock)
    await directory.channels()
    fail = true
    clock = 10 * 60_000
    expect((await directory.channels()).length).toBe(2)
  })

  it('hands out the members it already has without waiting, and refreshes them in the background', async () => {
    let clock = 0
    const { api, calls } = fakeApi()
    const directory = createDirectory(api, () => clock)
    expect(directory.knownMembers()).toEqual([])
    await directory.members()
    expect(directory.knownMembers().map((member) => member.name)).toEqual(['Rui Batista'])
    expect(calls.members).toBe(1)
    clock = 11 * 60_000
    expect(directory.knownMembers()).toHaveLength(1)
    await directory.members()
    expect(calls.members).toBe(2)
  })

  it('reads the Slack error code', () => {
    expect(slackErrorCode({ data: { error: 'missing_scope' } })).toBe('missing_scope')
    expect(slackErrorCode(new Error('boom'))).toBe('slack_error')
  })
})
