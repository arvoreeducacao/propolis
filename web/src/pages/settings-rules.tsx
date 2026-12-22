import { type ReactNode, useMemo, useRef, useState } from 'react'
import type { Board } from '../api.js'
import { Icon, type IconName } from '../components/icons.js'
import { Popover } from '../components/popover.js'
import { type SearchItem, SearchList } from '../components/search-list.js'
import { Toggle } from '../components/ui.js'
import { useI18n } from '../i18n.js'

type Rules = Board['settings']['rules']

const COMMON_ZONES = [
  'America/Sao_Paulo',
  'America/Manaus',
  'America/Fortaleza',
  'America/Mexico_City',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/Lisbon',
  'Europe/London',
  'UTC',
]

function zoneLabel(zone: string): string {
  return zone.replaceAll('_', ' ')
}

function NumberInput({
  value,
  min,
  max,
  label,
  enabled,
  onChange,
}: {
  value: number
  min: number
  max: number
  label: string
  enabled: boolean
  onChange: (value: number) => void
}) {
  if (!enabled) return <b className="num-static">{value}</b>
  return (
    <input
      type="number"
      className="num-input"
      aria-label={label}
      min={min}
      max={max}
      value={value}
      onChange={(event) => {
        const next = Number.parseInt(event.target.value, 10)
        if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)))
      }}
    />
  )
}

function Template({ template, slots }: { template: string; slots: Record<string, ReactNode> }) {
  const parts = template.split(/(\{\w+\})/g)
  return (
    <>
      {parts.map((part, index) => {
        const name = part.match(/^\{(\w+)\}$/)?.[1]
        const key = `${index}:${part}`
        return name && name in slots ? <span key={key}>{slots[name]}</span> : <span key={key}>{part}</span>
      })}
    </>
  )
}

function RuleRow({
  icon,
  title,
  enabled,
  onToggle,
  children,
}: {
  icon: IconName
  title: string
  enabled: boolean
  onToggle: (next: boolean) => void
  children: ReactNode
}) {
  return (
    <div className={`row rule-row ${enabled ? '' : 'off'}`}>
      <span className="row-icon">
        <Icon name={icon} size={15} />
      </span>
      <div>
        <div className="row-title">{title}</div>
        <div className="row-sub rule-text">{children}</div>
      </div>
      <Toggle checked={enabled} label={title} onChange={onToggle} />
    </div>
  )
}

function TimeZonePicker({ value, onChange }: { value?: string; onChange: (zone?: string) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)

  const items = useMemo<SearchItem[]>(() => {
    const all = Intl.supportedValuesOf('timeZone')
    const first = [value, ...COMMON_ZONES].filter((zone): zone is string => Boolean(zone))
    const ordered = [...new Set([...first, ...all])]
    return [
      {
        key: '',
        text: t('settings.rules.timeZoneDefault'),
        render: <span className="option-name muted">{t('settings.rules.timeZoneDefault')}</span>,
      },
      ...ordered.map((zone) => ({
        key: zone,
        text: zoneLabel(zone),
        render: (
          <>
            <span className="option-name">{zoneLabel(zone)}</span>
            {zone === value ? <Icon name="check" size={14} /> : null}
          </>
        ),
      })),
    ]
  }, [value, t])

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="select-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('settings.rules.timeZone')}
        onClick={() => setOpen(!open)}
      >
        <span className={`option-name ${value ? '' : 'muted'}`}>
          {value ? zoneLabel(value) : t('settings.rules.timeZoneDefault')}
        </span>
        <Icon name="caret-down" size={13} />
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          label={t('settings.rules.timeZone')}
          onClose={() => setOpen(false)}
          align="end"
        >
          <SearchList
            items={items}
            label={t('settings.rules.timeZoneSearch')}
            placeholder={t('settings.rules.timeZoneSearch')}
            emptyText={t('settings.rules.timeZoneNoMatch')}
            selectedKey={value ?? ''}
            onPick={(key) => {
              onChange(key || undefined)
              setOpen(false)
            }}
          />
        </Popover>
      ) : null}
    </>
  )
}

const DEFAULT_ESCALATION_DAYS = 1

function EscalationRow({ rules, onChange }: { rules: Rules; onChange: (patch: Partial<Rules>) => void }) {
  const { t, plural } = useI18n()
  const escalation = rules.escalation
  const [mention, setMention] = useState(escalation?.slackMention ?? '')
  const [days, setDays] = useState(escalation?.afterBusinessDays ?? DEFAULT_ESCALATION_DAYS)
  const enabled = Boolean(escalation?.slackMention)
  const title = t('settings.rules.escalation')

  const save = (nextMention: string, nextDays: number) => {
    const slackMention = nextMention.trim()
    onChange({ escalation: slackMention ? { slackMention, afterBusinessDays: nextDays } : undefined })
  }

  return (
    <div className={`row rule-row escalation-row ${enabled ? '' : 'off'}`}>
      <span className="row-icon">
        <Icon name="at" size={15} />
      </span>
      <div>
        <div className="row-title">{title}</div>
        <div className="row-sub rule-text">
          <Template
            template={plural('settings.rules.escalationText', days)}
            slots={{
              days: (
                <NumberInput
                  label={`${title}: ${t('settings.rules.businessDays')}`}
                  enabled
                  value={days}
                  min={1}
                  max={10}
                  onChange={(value) => {
                    setDays(value)
                    save(mention, value)
                  }}
                />
              ),
            }}
          />
        </div>
      </div>
      <input
        className="input mono escalation-input"
        aria-label={t('settings.rules.escalationId')}
        title={t('settings.rules.escalationId')}
        placeholder="S0123456789"
        spellCheck={false}
        autoComplete="off"
        value={mention}
        onChange={(event) => {
          const next = event.target.value.trim()
          setMention(next)
          save(next, days)
        }}
      />
    </div>
  )
}

export function RulesSection({
  rules,
  onChange,
}: {
  rules: Rules
  onChange: (patch: Partial<Rules>) => void
}) {
  const { t } = useI18n()
  const nudge = rules.nudgeAfterDays !== undefined
  const autoClose = rules.autoCloseAfterBusinessDays !== undefined
  const stillNeeded = rules.stillNeededAfterDays !== undefined
  const handoffDigest = rules.handoffDigestAtHour !== undefined

  return (
    <div className="list">
      <RuleRow
        icon="alarm"
        title={t('settings.rules.nudge')}
        enabled={nudge}
        onToggle={(next) =>
          onChange({
            nudgeAfterDays: next ? 2 : undefined,
            nudgeAtHour: next ? (rules.nudgeAtHour ?? 9) : rules.nudgeAtHour,
          })
        }
      >
        <Template
          template={t('settings.rules.nudgeText')}
          slots={{
            hour: (
              <NumberInput
                label={`${t('settings.rules.nudge')}: ${t('settings.rules.hour')}`}
                enabled={nudge}
                value={rules.nudgeAtHour ?? 9}
                min={0}
                max={23}
                onChange={(value) => onChange({ nudgeAtHour: value })}
              />
            ),
            days: (
              <NumberInput
                label={`${t('settings.rules.nudge')}: ${t('settings.rules.days')}`}
                enabled={nudge}
                value={rules.nudgeAfterDays ?? 2}
                min={0}
                max={365}
                onChange={(value) => onChange({ nudgeAfterDays: value })}
              />
            ),
          }}
        />
      </RuleRow>
      <RuleRow
        icon="bell"
        title={t('settings.rules.reply')}
        enabled={Boolean(rules.notifyOwnerOnReply)}
        onToggle={(next) => onChange({ notifyOwnerOnReply: next })}
      >
        {t('settings.rules.replyText')}
      </RuleRow>
      <RuleRow
        icon="bell"
        title={t('settings.rules.answer')}
        enabled={rules.notifyRequester === true}
        onToggle={(next) => onChange({ notifyRequester: next || undefined })}
      >
        {t('settings.rules.answerText')}
      </RuleRow>
      <RuleRow
        icon="bell"
        title={t('settings.rules.handoffDigest')}
        enabled={handoffDigest}
        onToggle={(next) => onChange({ handoffDigestAtHour: next ? 17 : undefined })}
      >
        <Template
          template={t('settings.rules.handoffDigestText')}
          slots={{
            hour: (
              <NumberInput
                label={`${t('settings.rules.handoffDigest')}: ${t('settings.rules.hour')}`}
                enabled={handoffDigest}
                value={rules.handoffDigestAtHour ?? 17}
                min={0}
                max={23}
                onChange={(value) => onChange({ handoffDigestAtHour: value })}
              />
            ),
          }}
        />
      </RuleRow>
      <RuleRow
        icon="hourglass"
        title={t('settings.rules.autoClose')}
        enabled={autoClose}
        onToggle={(next) => onChange({ autoCloseAfterBusinessDays: next ? 3 : undefined })}
      >
        <Template
          template={t('settings.rules.autoCloseText')}
          slots={{
            days: (
              <NumberInput
                label={`${t('settings.rules.autoClose')}: ${t('settings.rules.days')}`}
                enabled={autoClose}
                value={rules.autoCloseAfterBusinessDays ?? 3}
                min={0}
                max={365}
                onChange={(value) => onChange({ autoCloseAfterBusinessDays: value })}
              />
            ),
          }}
        />
      </RuleRow>
      {autoClose && rules.slackNotices === false ? (
        <RuleRow
          icon="chat"
          title={t('settings.rules.autoCloseNote')}
          enabled={rules.autoCloseNoteInThread === true}
          onToggle={(next) => onChange({ autoCloseNoteInThread: next || undefined })}
        >
          {t('settings.rules.autoCloseNoteText')}
        </RuleRow>
      ) : null}
      <RuleRow
        icon="chat"
        title={t('settings.rules.reopen')}
        enabled={Boolean(rules.reopenOnReply)}
        onToggle={(next) => onChange({ reopenOnReply: next || undefined })}
      >
        {t('settings.rules.reopenText')}
      </RuleRow>
      <RuleRow
        icon="question"
        title={t('settings.rules.stillNeeded')}
        enabled={stillNeeded}
        onToggle={(next) => onChange({ stillNeededAfterDays: next ? 14 : undefined })}
      >
        <Template
          template={t('settings.rules.stillNeededText')}
          slots={{
            days: (
              <NumberInput
                label={`${t('settings.rules.stillNeeded')}: ${t('settings.rules.days')}`}
                enabled={stillNeeded}
                value={rules.stillNeededAfterDays ?? 14}
                min={0}
                max={365}
                onChange={(value) => onChange({ stillNeededAfterDays: value })}
              />
            ),
          }}
        />
      </RuleRow>
      <RuleRow
        icon="chat"
        title={t('settings.rules.closeNotice')}
        enabled={rules.closeNoticeInThread !== false}
        onToggle={(next) => onChange({ closeNoticeInThread: next ? undefined : false })}
      >
        {t('settings.rules.closeNoticeText')}
      </RuleRow>
      <RuleRow
        icon="check-circle"
        title={t('settings.rules.approvalsInThread')}
        enabled={rules.approvalsInThread === true}
        onToggle={(next) => onChange({ approvalsInThread: next || undefined })}
      >
        {t('settings.rules.approvalsInThreadText')}
      </RuleRow>
      <EscalationRow rules={rules} onChange={onChange} />
      <div className="row">
        <span className="row-icon">
          <Icon name="globe" size={15} />
        </span>
        <div>
          <div className="row-title">{t('settings.rules.timeZone')}</div>
          <div className="row-sub">{t('settings.rules.timeZoneHint')}</div>
        </div>
        <TimeZonePicker value={rules.timeZone} onChange={(timeZone) => onChange({ timeZone })} />
      </div>
    </div>
  )
}
