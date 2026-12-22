import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type ReactionView } from '../api.js'
import { useAppData } from '../data.js'
import { useEmoji } from '../emoji.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Icon } from './icons.js'
import { Popover } from './popover.js'

type ReactionsByMessage = Record<string, ReactionView[]>
type Toggle = (messageId: number, name: string, on: boolean) => Promise<void>

const REFRESH_MS = 30_000
const QUICK = [
  '+1',
  'white_check_mark',
  'eyes',
  'raised_hands',
  'heart',
  'tada',
  'joy',
  'pray',
  'clap',
  'rocket',
  'thinking_face',
  'cry',
]

function applyToggle(views: ReactionView[], name: string, on: boolean, me: { id: string; name: string }) {
  const known = views.some((view) => view.name === name)
  const next = known ? views : [...views, { name, people: [], mine: false }]
  return next
    .map((view) => {
      if (view.name !== name) return view
      const others = view.people.filter((person) => person.id !== me.id)
      return { ...view, mine: on, people: on ? [...others, me] : others }
    })
    .filter((view) => view.people.length > 0)
}

export function useReactions(requestId: string): { views: ReactionsByMessage; toggle: Toggle } {
  const { me } = useAppData()
  const path = `/requests/${encodeURIComponent(requestId)}`
  const loaded = useApi<ReactionsByMessage>(`${path}/reactions`, REFRESH_MS)
  const [views, setViews] = useState<ReactionsByMessage>({})
  const pending = useRef(0)
  const { data, reload } = loaded

  useEffect(() => {
    if (pending.current === 0) setViews(data ?? {})
  }, [data])

  const toggle = useCallback<Toggle>(
    async (messageId, name, on) => {
      pending.current += 1
      setViews((current) => ({
        ...current,
        [messageId]: applyToggle(current[messageId] ?? [], name, on, { id: me.id, name: me.name }),
      }))
      try {
        await api(`${path}/messages/${messageId}/reactions`, { method: 'POST', body: { name, on } })
      } finally {
        pending.current -= 1
        if (pending.current === 0) await reload()
      }
    },
    [path, reload, me.id, me.name],
  )

  return { views, toggle }
}

function EmojiGlyph({ name }: { name: string }) {
  const glyph = useEmoji()(name)
  return glyph ? <span className="emoji">{glyph}</span> : <span className="emoji-name">:{name}:</span>
}

export function ReactionPills({
  messageId,
  views,
  toggle,
}: {
  messageId: number
  views: ReactionView[]
  toggle: Toggle
}) {
  const { t, locale } = useI18n()
  if (views.length === 0) return null
  const names = new Intl.ListFormat(locale)
  return (
    <div className="reactions">
      {views.map((view) => {
        const who = names.format(view.people.map((person) => person.name || t('ev.someone')))
        return (
          <button
            type="button"
            key={view.name}
            className={`reaction ${view.mine ? 'mine' : ''}`}
            aria-pressed={view.mine}
            aria-label={t('react.who', { emoji: view.name.replaceAll('_', ' '), people: who })}
            onClick={() => void toggle(messageId, view.name, !view.mine)}
          >
            <EmojiGlyph name={view.name} />
            <span className="count">{view.people.length}</span>
            <span className="reaction-who" aria-hidden="true">
              {who}
            </span>
          </button>
        )
      })}
      <AddReaction messageId={messageId} views={views} toggle={toggle} />
    </div>
  )
}

export function AddReaction({
  messageId,
  views,
  toggle,
  floating = false,
}: {
  messageId: number
  views: ReactionView[]
  toggle: Toggle
  floating?: boolean
}) {
  const { t } = useI18n()
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        ref={button}
        className={`react ${floating ? 'floating' : ''}`}
        aria-label={t('react.add')}
        title={t('react.add')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="smiley" size={16} />
      </button>
      {open ? (
        <Popover
          anchor={button}
          label={t('react.add')}
          align="end"
          className="reaction-picker"
          onClose={() => {
            setOpen(false)
            button.current?.focus()
          }}
        >
          {QUICK.map((name) => {
            const mine = views.some((view) => view.name === name && view.mine)
            return (
              <button
                type="button"
                key={name}
                aria-label={name.replaceAll('_', ' ')}
                aria-pressed={mine}
                onClick={() => {
                  setOpen(false)
                  void toggle(messageId, name, !mine)
                }}
              >
                <EmojiGlyph name={name} />
              </button>
            )
          })}
        </Popover>
      ) : null}
    </>
  )
}
