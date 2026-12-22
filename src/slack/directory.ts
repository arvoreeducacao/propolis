import { listBoards } from '../domain/boards.js'
import {
  getPerson,
  listPeople,
  needsProfile,
  setPersonAvatar,
  slackUserIdOf,
  upsertSlackPerson,
} from '../domain/people.js'
import type { Person } from '../domain/types.js'
import type { SlackApi, SlackChannel, SlackMember } from './api.js'

const CHANNEL_TTL_MS = 5 * 60_000
const MEMBER_TTL_MS = 10 * 60_000

export interface SlackDirectory {
  channels(): Promise<SlackChannel[]>
  members(): Promise<SlackMember[]>
  knownMembers(): SlackMember[]
  resolve(personIds: string[]): Promise<Person[]>
  sweep(): Promise<number>
}

interface Cache<T> {
  value?: T
  at: number
  pending?: Promise<T>
}

export function slackErrorCode(error: unknown): string {
  const code = (error as { data?: { error?: unknown } } | undefined)?.data?.error
  return typeof code === 'string' ? code : 'slack_error'
}

export function createDirectory(api: SlackApi, now: () => number = Date.now): SlackDirectory {
  const channelCache: Cache<SlackChannel[]> = { at: 0 }
  const memberCache: Cache<SlackMember[]> = { at: 0 }

  async function cached<T>(cache: Cache<T>, ttl: number, load: () => Promise<T>): Promise<T> {
    if (cache.value !== undefined && now() - cache.at < ttl) return cache.value
    if (cache.pending) return cache.pending
    cache.pending = load()
      .then((value) => {
        cache.value = value
        cache.at = now()
        return value
      })
      .catch((error: unknown) => {
        if (cache.value !== undefined) return cache.value
        throw error
      })
      .finally(() => {
        cache.pending = undefined
      })
    return cache.pending
  }

  async function resolveOne(personId: string): Promise<Person | undefined> {
    const known = getPerson(personId)
    const slackUserId = known?.slackUserId ?? slackUserIdOf(personId)
    if (!slackUserId) return known
    if (known && !needsProfile(known)) return known
    let profile: Awaited<ReturnType<SlackApi['fetchProfile']>>
    try {
      profile = await api.fetchProfile(slackUserId)
    } catch (error) {
      console.error('could not fetch slack profile', slackErrorCode(error))
    }
    if (!profile && known) return known
    return upsertSlackPerson({
      slackUserId,
      name: profile?.name ?? slackUserId,
      email: profile?.email,
      avatarUrl: profile?.avatarUrl,
    })
  }

  async function refreshAvatars(): Promise<void> {
    const listed = await members()
    const bySlackId = new Map(listed.map((member) => [member.slackUserId, member]))
    const byEmail = new Map(listed.map((member) => [member.email?.toLowerCase(), member]))
    for (const person of listPeople()) {
      const member = person.slackUserId
        ? bySlackId.get(person.slackUserId)
        : person.email
          ? byEmail.get(person.email.toLowerCase())
          : undefined
      if (member?.avatarUrl && member.avatarUrl !== person.avatarUrl)
        setPersonAvatar(person.id, member.avatarUrl)
    }
  }

  async function resolve(personIds: string[]): Promise<Person[]> {
    const resolved: Person[] = []
    for (const personId of new Set(personIds)) {
      const person = await resolveOne(personId)
      if (person) resolved.push(person)
    }
    return resolved
  }

  const members = () =>
    cached(memberCache, MEMBER_TTL_MS, async () => {
      if (!api.listMembers) return []
      const listed = await api.listMembers()
      return listed.sort((a, b) => a.name.localeCompare(b.name))
    })

  return {
    channels: () =>
      cached(channelCache, CHANNEL_TTL_MS, async () => {
        if (!api.listChannels) return []
        const channels = await api.listChannels()
        return channels.sort((a, b) => a.name.localeCompare(b.name))
      }),
    members,
    knownMembers() {
      if (memberCache.value === undefined || now() - memberCache.at >= MEMBER_TTL_MS)
        members().catch((error: unknown) =>
          console.error('could not list slack members', slackErrorCode(error)),
        )
      return memberCache.value ?? []
    },
    resolve,
    async sweep() {
      const ids = new Set<string>()
      for (const person of listPeople()) if (person.slackUserId && needsProfile(person)) ids.add(person.id)
      for (const board of listBoards())
        for (const personId of [
          ...board.settings.rotation.map((member) => member.personId),
          ...board.settings.types.flatMap((type) => (type.ownerId ? [type.ownerId] : [])),
        ])
          if (!getPerson(personId)) ids.add(personId)
      const resolved = await resolve([...ids])
      await refreshAvatars().catch((error: unknown) =>
        console.error('could not refresh the photos', slackErrorCode(error)),
      )
      return resolved.filter((person) => !needsProfile(person)).length
    },
  }
}

let active: SlackDirectory | undefined

export function setSlackDirectory(next: SlackDirectory | undefined): void {
  active = next
}

export function slackDirectory(): SlackDirectory | undefined {
  return active
}
