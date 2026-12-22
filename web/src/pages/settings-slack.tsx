import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Board, type PublicPerson } from '../api.js'
import { Icon } from '../components/icons.js'
import { Popover } from '../components/popover.js'
import { type SearchItem, SearchList } from '../components/search-list.js'
import { Avatar } from '../components/ui.js'
import { useAppData } from '../data.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'

type RotationMember = Board['settings']['rotation'][number]

interface ChannelList {
  available: boolean
  reason?: string
  channels: { id: string; name: string; isPrivate: boolean; isMember: boolean }[]
}

interface MemberList {
  available: boolean
  members: { slackUserId: string; name: string; avatarUrl?: string }[]
}

const SLACK_ID = /^[UW][A-Z0-9]{6,}$/

export function isNameless(person: PublicPerson | undefined): boolean {
  if (!person) return true
  const name = person.name.trim()
  return !name || name === person.id || name === person.slackUserId || SLACK_ID.test(name)
}

export function ChannelPicker({
  value,
  privateOnly,
  onChange,
}: {
  value?: string
  privateOnly?: boolean
  onChange: (next?: string) => void
}) {
  const { t } = useI18n()
  const list = useApi<ChannelList>('/slack/channels')
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const known = list.data?.channels ?? []
  const channels = known.filter((channel) => channel.isPrivate || !privateOnly)
  const selected = known.find((channel) => channel.id === value)

  if (list.data && !list.data.available) {
    const reasonKey = `settings.slack.unavailable.${list.data.reason}` as MessageKey
    const explained = ['missing_scope', 'slack_disabled'].includes(list.data.reason ?? '')
    return (
      <div className="channel-fallback">
        <input
          className="input mono"
          aria-label={t('settings.slack.id')}
          placeholder="C0123456789"
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value.trim() || undefined)}
        />
        <span className="field-hint">{t(explained ? reasonKey : 'settings.slack.unavailable.other')}</span>
      </div>
    )
  }

  const items: SearchItem[] = channels.map((channel) => ({
    key: channel.id,
    text: channel.name,
    render: (
      <>
        <Icon name={channel.isPrivate ? 'lock' : 'hash'} size={14} />
        <span className="option-name">{channel.name}</span>
        {channel.isMember ? null : <span className="option-note">{t('settings.slack.notMember')}</span>}
        {channel.id === value ? <Icon name="check" size={14} /> : null}
      </>
    ),
  }))
  if (value) {
    items.unshift({
      key: '',
      text: t('settings.slack.none'),
      render: <span className="option-name muted">{t('settings.slack.none')}</span>,
    })
  }

  return (
    <div className="channel-picker">
      <button
        ref={anchor}
        type="button"
        className="select-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('settings.slack.choose')}
        onClick={() => setOpen(!open)}
      >
        {selected ? (
          <>
            <Icon name={selected.isPrivate ? 'lock' : 'hash'} size={14} />
            <span className="option-name">{selected.name}</span>
          </>
        ) : value ? (
          <span className="option-name mono">{value}</span>
        ) : (
          <span className="option-name muted">{t('settings.slack.choose')}</span>
        )}
        <Icon name="caret-down" size={13} />
      </button>
      {selected && !selected.isMember ? (
        <span className="field-hint warn">{t('settings.slack.inviteBot', { channel: selected.name })}</span>
      ) : null}
      {open ? (
        <Popover
          anchor={anchor}
          label={t('settings.slack.choose')}
          onClose={() => setOpen(false)}
          align="end"
        >
          <SearchList
            items={items}
            label={t('settings.slack.search')}
            placeholder={t('settings.slack.search')}
            emptyText={t('settings.slack.noMatch')}
            loading={list.loading && !list.data}
            selectedKey={value}
            onPick={(key) => {
              onChange(key || undefined)
              setOpen(false)
            }}
          />
        </Popover>
      ) : null}
    </div>
  )
}

function isoDay(offsetDays: number): string {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function isAway(member: RotationMember): boolean {
  return Boolean(member.awayUntil && new Date(member.awayUntil).getTime() > Date.now())
}

function AwayMenu({
  member,
  name,
  onChange,
}: {
  member: RotationMember
  name: string
  onChange: (awayUntil?: string) => void
}) {
  const { t, locale } = useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const away = isAway(member)
  const back = member.awayUntil
    ? new Date(`${member.awayUntil.slice(0, 10)}T12:00:00`).toLocaleDateString(locale, {
        day: '2-digit',
        month: '2-digit',
      })
    : ''
  const pick = (next?: string) => {
    onChange(next)
    setOpen(false)
  }
  const options: { key: MessageKey; days: number }[] = [
    { key: 'settings.rotation.tomorrow', days: 1 },
    { key: 'settings.rotation.week', days: 7 },
    { key: 'settings.rotation.twoWeeks', days: 14 },
  ]

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`chip-action ${away ? 'away' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          away ? t('settings.rotation.backOn', { date: back }) : t('settings.rotation.setAway', { name })
        }
        title={away ? undefined : t('settings.rotation.setAway', { name })}
        onClick={() => setOpen(!open)}
      >
        <Icon name="clock" size={13} />
        {away ? <span>{t('settings.rotation.backOn', { date: back })}</span> : null}
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          label={t('settings.rotation.awayTitle', { name })}
          onClose={() => setOpen(false)}
        >
          <div className="menu away-menu">
            <div className="menu-label">{t('settings.rotation.awayTitle', { name })}</div>
            {options.map((option) => (
              <button
                key={option.key}
                type="button"
                className="menu-item"
                onClick={() => pick(isoDay(option.days))}
              >
                {t(option.key)}
                <span className="menu-meta">
                  {new Date(`${isoDay(option.days)}T12:00:00`).toLocaleDateString(locale, {
                    day: '2-digit',
                    month: 'short',
                  })}
                </span>
              </button>
            ))}
            <label className="menu-date">
              <span>{t('settings.rotation.onDate')}</span>
              <input
                type="date"
                className="input"
                min={isoDay(1)}
                value={member.awayUntil?.slice(0, 10) ?? ''}
                onChange={(event) => event.target.value && pick(event.target.value)}
              />
            </label>
            {member.awayUntil ? (
              <button type="button" className="menu-item" onClick={() => pick(undefined)}>
                <Icon name="check" size={14} />
                {t('settings.rotation.isBack')}
              </button>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </>
  )
}

function usePersonItems(excludedKey: string, members: MemberList | undefined): SearchItem[] {
  const { people } = useAppData()
  return useMemo<SearchItem[]>(() => {
    const excluded = new Set(excludedKey.split(','))
    const known = new Set(people.map((person) => person.slackUserId).filter(Boolean))
    const fromPeople = people
      .filter((person) => !excluded.has(person.id) && !isNameless(person))
      .map((person) => ({ id: person.id, name: person.name, avatarUrl: person.avatarUrl }))
    const fromSlack = (members?.members ?? [])
      .filter((member) => !known.has(member.slackUserId) && !excluded.has(`slack:${member.slackUserId}`))
      .map((member) => ({
        id: `slack:${member.slackUserId}`,
        name: member.name,
        avatarUrl: member.avatarUrl,
      }))
    return [...fromPeople, ...fromSlack]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((person) => ({
        key: person.id,
        text: person.name,
        render: (
          <>
            <Avatar person={person} size="sm" />
            <span className="option-name">{person.name}</span>
          </>
        ),
      }))
  }, [people, members, excludedKey])
}

function useEnsurePerson(): (personId: string) => Promise<void> {
  const { personById, reloadPeople } = useAppData()
  return async (personId: string) => {
    if (personById(personId)) return
    await api('/people/resolve', { method: 'POST', body: { ids: [personId] } }).catch(() => undefined)
    await reloadPeople()
  }
}

export function PersonPicker({
  value,
  label,
  emptyLabel,
  onChange,
}: {
  value?: string
  label: string
  emptyLabel: string
  onChange: (personId?: string) => void
}) {
  const { t } = useI18n()
  const { personById, reloadPeople } = useAppData()
  const ensurePerson = useEnsurePerson()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const members = useApi<MemberList>(open ? '/slack/members' : null)
  const asked = useRef(false)
  const person = personById(value)
  const nameless = Boolean(value) && isNameless(person)

  useEffect(() => {
    if (!value || !nameless || asked.current) return
    asked.current = true
    api('/people/resolve', { method: 'POST', body: { ids: [value] } })
      .then(() => reloadPeople())
      .catch(() => undefined)
  }, [value, nameless, reloadPeople])

  const choices = usePersonItems(value ?? '', members.data)
  const items: SearchItem[] = value
    ? [
        {
          key: '',
          text: emptyLabel,
          render: <span className="option-name muted">{emptyLabel}</span>,
        },
        ...choices,
      ]
    : choices
  const name = nameless ? t('settings.rotation.unknown') : person?.name

  return (
    <div className="person-picker">
      <button
        ref={anchor}
        type="button"
        className="select-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={name ? `${label}: ${name}` : `${label}: ${emptyLabel}`}
        title={nameless ? value : undefined}
        onClick={() => setOpen(!open)}
      >
        {value ? (
          <>
            <Avatar person={nameless ? { name: '?' } : person} size="sm" />
            <span className="option-name">{name}</span>
          </>
        ) : (
          <>
            <Icon name="user-circle" size={14} />
            <span className="option-name muted">{emptyLabel}</span>
          </>
        )}
        <Icon name="caret-down" size={13} />
      </button>
      {open ? (
        <Popover anchor={anchor} label={label} onClose={() => setOpen(false)} align="end">
          <SearchList
            items={items}
            label={t('settings.rotation.search')}
            placeholder={t('settings.rotation.search')}
            emptyText={t('settings.rotation.noMatch')}
            loading={members.loading && !members.data && choices.length === 0}
            onPick={(key) => {
              setOpen(false)
              if (!key) {
                onChange(undefined)
                return
              }
              void ensurePerson(key).then(() => onChange(key))
            }}
          />
        </Popover>
      ) : null}
    </div>
  )
}

function useResolveNames(ids: string[]): boolean {
  const { personById, reloadPeople } = useAppData()
  const [resolving, setResolving] = useState(false)
  const asked = useRef(new Set<string>())
  const pending = ids.filter((id) => isNameless(personById(id)) && !asked.current.has(id)).join(',')

  useEffect(() => {
    if (!pending) return
    const unresolved = pending.split(',')
    for (const id of unresolved) asked.current.add(id)
    setResolving(true)
    api('/people/resolve', { method: 'POST', body: { ids: unresolved } })
      .then(() => reloadPeople())
      .catch(() => undefined)
      .finally(() => setResolving(false))
  }, [pending, reloadPeople])

  return resolving
}

export function MembersEditor({
  members,
  onChange,
}: {
  members: string[]
  onChange: (next: string[]) => void
}) {
  const { t } = useI18n()
  const { me, people, personById } = useAppData()
  const ensurePerson = useEnsurePerson()
  const resolving = useResolveNames(members)
  const [adding, setAdding] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const directory = useApi<MemberList>(adding ? '/slack/members' : null)
  const items = usePersonItems(members.join(','), directory.data)

  const add = async (personId: string) => {
    setAdding(false)
    await ensurePerson(personId)
    onChange([...members, personId])
  }

  return (
    <div className="rotation-list">
      {members.map((personId) => {
        const person = personById(personId)
        const nameless = isNameless(person)
        const name = nameless ? t('settings.rotation.unknown') : (person?.name ?? '')
        return (
          <div className="person-chip" key={personId}>
            {nameless && resolving ? (
              <span className="avatar sm skeleton round" />
            ) : (
              <Avatar person={nameless ? { name: '?' } : person} size="sm" />
            )}
            <span className="chip-name" title={nameless ? personId : undefined}>
              {name}
            </span>
            {personId === me.id ? null : (
              <button
                type="button"
                className="chip-action"
                aria-label={`${t('common.remove')}: ${name}`}
                onClick={() => onChange(members.filter((id) => id !== personId))}
              >
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        )
      })}
      <button
        ref={anchor}
        type="button"
        className="button small dashed"
        aria-haspopup="dialog"
        aria-expanded={adding}
        onClick={() => setAdding(!adding)}
      >
        <Icon name="plus" size={14} />
        {t('settings.rotation.add')}
      </button>
      {adding ? (
        <Popover anchor={anchor} label={t('settings.rotation.add')} onClose={() => setAdding(false)}>
          <SearchList
            items={items}
            label={t('settings.rotation.search')}
            placeholder={t('settings.rotation.search')}
            emptyText={t('settings.rotation.noMatch')}
            loading={directory.loading && !directory.data && people.length === 0}
            onPick={(key) => void add(key)}
          />
        </Popover>
      ) : null}
    </div>
  )
}

export function RotationEditor({
  rotation,
  onChange,
}: {
  rotation: RotationMember[]
  onChange: (next: RotationMember[]) => void
}) {
  const { t } = useI18n()
  const { people, personById } = useAppData()
  const ensurePerson = useEnsurePerson()
  const resolving = useResolveNames(rotation.map((member) => member.personId))
  const [adding, setAdding] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const members = useApi<MemberList>(adding ? '/slack/members' : null)

  const rotationKey = rotation.map((member) => member.personId).join(',')
  const items = usePersonItems(rotationKey, members.data)

  const add = async (personId: string) => {
    setAdding(false)
    await ensurePerson(personId)
    onChange([...rotation, { personId }])
  }

  return (
    <div className="rotation-list">
      {rotation.map((member) => {
        const person = personById(member.personId)
        const nameless = isNameless(person)
        const name = nameless ? t('settings.rotation.unknown') : (person?.name ?? '')
        return (
          <div className={`person-chip ${isAway(member) ? 'is-away' : ''}`} key={member.personId}>
            {nameless && resolving ? (
              <span className="avatar sm skeleton round" />
            ) : (
              <Avatar person={nameless ? { name: '?' } : person} size="sm" />
            )}
            <span className="chip-name" title={nameless ? member.personId : undefined}>
              {name}
            </span>
            <AwayMenu
              member={member}
              name={name}
              onChange={(awayUntil) =>
                onChange(
                  rotation.map((item) => (item.personId === member.personId ? { ...item, awayUntil } : item)),
                )
              }
            />
            <button
              type="button"
              className="chip-action"
              aria-label={`${t('common.remove')}: ${name}`}
              onClick={() => onChange(rotation.filter((item) => item.personId !== member.personId))}
            >
              <Icon name="x" size={13} />
            </button>
          </div>
        )
      })}
      <button
        ref={anchor}
        type="button"
        className="button small dashed"
        aria-haspopup="dialog"
        aria-expanded={adding}
        onClick={() => setAdding(!adding)}
      >
        <Icon name="plus" size={14} />
        {t('settings.rotation.add')}
      </button>
      {adding ? (
        <Popover anchor={anchor} label={t('settings.rotation.add')} onClose={() => setAdding(false)}>
          <SearchList
            items={items}
            label={t('settings.rotation.search')}
            placeholder={t('settings.rotation.search')}
            emptyText={t('settings.rotation.noMatch')}
            loading={members.loading && !members.data && people.length === 0}
            onPick={(key) => void add(key)}
          />
        </Popover>
      ) : null}
    </div>
  )
}
