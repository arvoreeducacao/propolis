import { type ReactNode, useEffect, useState } from 'react'
import { ApiError, type ApiToken, api, type Board } from '../api.js'
import { Icon, type IconName } from '../components/icons.js'
import { Empty, PageState, Toggle } from '../components/ui.js'
import { useAppData } from '../data.js'
import { optionValue, uniqueKey } from '../format.js'
import { useApi } from '../hooks.js'
import { type MessageKey, useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'
import { TokensSheet } from './tokens-sheet.js'

type Settings = Board['settings']
type Field = Settings['fields'][number]
type Rules = Settings['rules']

interface Draft {
  name: string
  description: string
  settings: Settings
}

function toDraft(board: Board): Draft {
  return { name: board.name, description: board.description, settings: structuredClone(board.settings) }
}

const KINDS: Field['kind'][] = ['select', 'text', 'file', 'person']
const KIND_ICON: Record<Field['kind'], IconName> = {
  select: 'squares',
  text: 'file',
  file: 'file',
  person: 'user',
}

export function SettingsPage({ boardId }: { boardId: string }) {
  const { t, plural } = useI18n()
  const { config, people, reloadBoards } = useAppData()
  const { navigate } = useRouter()
  const loaded = useApi<Board>(`/boards/${encodeURIComponent(boardId)}`)
  const tokens = useApi<ApiToken[]>('/tokens')
  const [saved, setSaved] = useState<Board | undefined>(undefined)
  const [draft, setDraft] = useState<Draft | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [issues, setIssues] = useState<string[]>([])
  const [justSaved, setJustSaved] = useState(false)
  const [tokensOpen, setTokensOpen] = useState(false)
  const [testResult, setTestResult] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (loaded.data && !saved) {
      setSaved(loaded.data)
      setDraft(toDraft(loaded.data))
    }
  }, [loaded.data, saved])

  if (loaded.error) return <Empty>{t('board.notFound')}</Empty>
  if (!draft || !saved) return <PageState loading={true} />

  const settings = draft.settings
  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(saved))
  const activeTokens = (tokens.data ?? []).filter(
    (token) => !token.revokedAt && (!token.boardId || token.boardId === boardId),
  ).length
  const patchSettings = (patch: Partial<Settings>) => {
    setJustSaved(false)
    setDraft({ ...draft, settings: { ...settings, ...patch } })
  }
  const patchRules = (patch: Partial<Rules>) => patchSettings({ rules: { ...settings.rules, ...patch } })
  const patchDraft = (patch: Partial<Draft>) => {
    setJustSaved(false)
    setDraft({ ...draft, ...patch })
  }

  const save = async () => {
    setSaving(true)
    setIssues([])
    try {
      const cleaned: Settings = {
        ...settings,
        inputs: { ...settings.inputs, slackChannelId: settings.inputs.slackChannelId?.trim() || undefined },
      }
      await api(`/boards/${encodeURIComponent(boardId)}/settings`, { method: 'PUT', body: cleaned })
      if (draft.name !== saved.name || draft.description !== saved.description) {
        await api(`/boards/${encodeURIComponent(boardId)}`, {
          method: 'PATCH',
          body: { name: draft.name, description: draft.description },
        })
      }
      const fresh = await api<Board>(`/boards/${encodeURIComponent(boardId)}`)
      setSaved(fresh)
      setDraft(toDraft(fresh))
      setJustSaved(true)
      await reloadBoards()
    } catch (error) {
      setIssues(error instanceof ApiError && error.issues.length > 0 ? error.issues : [t('settings.error')])
    } finally {
      setSaving(false)
    }
  }

  const testAgent = async () => {
    setTestResult(undefined)
    const result = await api<{ ok: boolean; status: number }>(
      `/boards/${encodeURIComponent(boardId)}/agent/test`,
      { method: 'POST' },
    )
    if (result.status === 0) setTestResult(t('settings.agent.failed'))
    else
      setTestResult(
        t(result.ok ? 'settings.agent.ok' : 'settings.agent.badStatus', { status: result.status }),
      )
  }

  const updateField = (index: number, patch: Partial<Field>) =>
    patchSettings({
      fields: settings.fields.map((field, position) => (position === index ? { ...field, ...patch } : field)),
    })

  const removeField = (index: number) => {
    const removed = settings.fields[index]
    patchSettings({
      fields: settings.fields.filter((_, position) => position !== index),
      defaultGroupBy: settings.defaultGroupBy === removed?.key ? undefined : settings.defaultGroupBy,
    })
  }

  const rotationPeople = settings.rotation.map((member) => ({
    member,
    person: people.find((person) => person.id === member.personId),
  }))
  const addable = people.filter(
    (person) => !settings.rotation.some((member) => member.personId === person.id),
  )
  const agent = settings.agent ?? { enabled: false, name: '', endpoint: '' }

  return (
    <>
      <div className="bar">
        <div className="crumb">
          <Link to={`/b/${encodeURIComponent(boardId)}`}>{saved.name}</Link>
          <Icon name="caret-right" size={12} />
          <b>{t('board.configure')}</b>
        </div>
        <span className="spacer" />
        {justSaved && !dirty ? (
          <span className="muted" role="status">
            {t('settings.saved')}
          </span>
        ) : null}
        <button
          type="button"
          className="button small"
          onClick={() => navigate(`/b/${encodeURIComponent(boardId)}`)}
        >
          {t('settings.discard')}
        </button>
        <button type="button" className="button small primary" disabled={!dirty || saving} onClick={save}>
          {saving ? t('settings.saving') : t('settings.save')}
        </button>
      </div>
      <div className="page settings">
        <div className="hero">
          <input
            className="title-input"
            style={{ width: `${Math.max(draft.name.length, 4) + 1}ch` }}
            aria-label={t('settings.name')}
            value={draft.name}
            onChange={(event) => patchDraft({ name: event.target.value })}
          />
          <span className="code">{saved.prefix}</span>
        </div>
        <input
          className="lede-input"
          aria-label={t('settings.description')}
          placeholder={t('settings.lede')}
          value={draft.description}
          onChange={(event) => patchDraft({ description: event.target.value })}
        />
        {issues.length > 0 ? (
          <div className="error" role="alert">
            {issues.map((issue) => (
              <div key={issue}>{issue}</div>
            ))}
          </div>
        ) : null}

        <Section title={t('settings.inputs.title')} hint={t('settings.inputs.hint')}>
          <div className="list">
            <div className="row">
              <span className="row-icon">
                <Icon name="slack" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.slack.title')}</div>
                <div className="row-sub">{t('settings.slack.hint')}</div>
              </div>
              <input
                className="input narrow mono"
                aria-label={t('settings.slack.id')}
                placeholder={t('settings.slack.id')}
                value={settings.inputs.slackChannelId ?? ''}
                onChange={(event) =>
                  patchSettings({ inputs: { ...settings.inputs, slackChannelId: event.target.value } })
                }
              />
            </div>
            <div className="row">
              <span className="row-icon">
                <Icon name="chat" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.dm.title')}</div>
                <div className="row-sub">{t('settings.dm.hint')}</div>
              </div>
              <Toggle
                checked={Boolean(settings.inputs.slackDirectMessages)}
                label={t('settings.dm.title')}
                onChange={(next) =>
                  patchSettings({ inputs: { ...settings.inputs, slackDirectMessages: next } })
                }
              />
            </div>
            <div className="row">
              <span className="row-icon">
                <Icon name="file" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.form.title')}</div>
                <div className="row-sub">{t('settings.form.hint')}</div>
              </div>
              <Toggle
                checked={settings.inputs.form !== false}
                label={t('settings.form.title')}
                onChange={(next) => patchSettings({ inputs: { ...settings.inputs, form: next } })}
              />
            </div>
            <div className="row">
              <span className="row-icon">
                <Icon name="plug" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.api.title')}</div>
                <div className="row-sub">
                  {t('settings.api.hint')} <b>{plural('settings.api.count', activeTokens)}</b>
                </div>
              </div>
              <button type="button" className="button small" onClick={() => setTokensOpen(true)}>
                {t('settings.api.tokens')}
              </button>
            </div>
          </div>
        </Section>

        <Section title={t('settings.types.title')} hint={t('settings.types.hint')}>
          <div className="list">
            {settings.types.map((type, index) => (
              <div className="row type-row" key={type.key}>
                <input
                  type="color"
                  className="color-input"
                  aria-label={t('settings.types.color')}
                  value={type.color}
                  onChange={(event) =>
                    patchSettings({
                      types: settings.types.map((item, position) =>
                        position === index ? { ...item, color: event.target.value.toUpperCase() } : item,
                      ),
                    })
                  }
                />
                <input
                  className="input"
                  aria-label={t('settings.types.label')}
                  value={type.label}
                  onChange={(event) =>
                    patchSettings({
                      types: settings.types.map((item, position) =>
                        position === index ? { ...item, label: event.target.value } : item,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('common.remove')}: ${type.label}`}
                  onClick={() =>
                    patchSettings({ types: settings.types.filter((_, position) => position !== index) })
                  }
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="add-row"
              onClick={() =>
                patchSettings({
                  types: [
                    ...settings.types,
                    {
                      key: uniqueKey(
                        'type',
                        settings.types.map((type) => type.key),
                      ),
                      label: t('settings.types.add'),
                      color: '#9A9AA3',
                    },
                  ],
                })
              }
            >
              <Icon name="plus" size={14} />
              {t('settings.types.add')}
            </button>
          </div>
        </Section>

        <Section title={t('settings.fields.title')} hint={t('settings.fields.hint')}>
          <div className="list">
            {settings.fields.map((field, index) => (
              <div className="field-edit" key={field.key}>
                <span className="row-icon">
                  <Icon name={KIND_ICON[field.kind]} size={15} />
                </span>
                <div className="field-main">
                  <input
                    className="input"
                    aria-label={t('settings.fields.label')}
                    value={field.label}
                    onChange={(event) => updateField(index, { label: event.target.value })}
                  />
                  {field.kind === 'select' ? (
                    <OptionsInput
                      options={field.options ?? []}
                      onChange={(options) => updateField(index, { options })}
                    />
                  ) : null}
                </div>
                <select
                  className="input narrow"
                  aria-label={t('settings.fields.kind')}
                  value={field.kind}
                  onChange={(event) => {
                    const kind = event.target.value as Field['kind']
                    updateField(index, {
                      kind,
                      groupable: kind === 'select' ? field.groupable : undefined,
                      options:
                        kind === 'select'
                          ? field.options?.length
                            ? field.options
                            : [{ value: 'option', label: 'Option' }]
                          : undefined,
                    })
                    if (kind !== 'select' && settings.defaultGroupBy === field.key)
                      patchSettings({ defaultGroupBy: undefined })
                  }}
                >
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`kind.${kind}` as MessageKey)}
                    </option>
                  ))}
                </select>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={Boolean(field.required)}
                    onChange={(event) => updateField(index, { required: event.target.checked })}
                  />
                  {t('settings.fields.required')}
                </label>
                {field.kind === 'select' ? (
                  <div className="group-controls">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={Boolean(field.groupable)}
                        onChange={(event) => {
                          updateField(index, { groupable: event.target.checked })
                          if (!event.target.checked && settings.defaultGroupBy === field.key)
                            patchSettings({ defaultGroupBy: undefined })
                        }}
                      />
                      {t('settings.fields.groupable')}
                    </label>
                    {field.groupable ? (
                      <label className="check">
                        <input
                          type="radio"
                          name="default-group"
                          checked={settings.defaultGroupBy === field.key}
                          onChange={() => patchSettings({ defaultGroupBy: field.key })}
                        />
                        {t('settings.fields.default')}
                      </label>
                    ) : null}
                  </div>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('common.remove')}: ${field.label}`}
                  onClick={() => removeField(index)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="add-row"
              onClick={() =>
                patchSettings({
                  fields: [
                    ...settings.fields,
                    {
                      key: uniqueKey(
                        'field',
                        settings.fields.map((field) => field.key),
                      ),
                      label: t('settings.fields.add'),
                      kind: 'text',
                    },
                  ],
                })
              }
            >
              <Icon name="plus" size={14} />
              {t('settings.fields.add')}
            </button>
          </div>
        </Section>

        <Section title={t('settings.agent.title')} hint={t('settings.agent.hint')}>
          <div className="list">
            <div className="row">
              <span className="row-icon">
                <Icon name="robot" size={15} />
              </span>
              <div>
                <input
                  className="input"
                  aria-label={t('settings.agent.name')}
                  placeholder={t('settings.agent.name')}
                  value={agent.name}
                  onChange={(event) => patchSettings({ agent: { ...agent, name: event.target.value } })}
                />
                <div className="row-sub">{t('settings.agent.enable')}</div>
              </div>
              <Toggle
                checked={agent.enabled}
                label={t('settings.agent.title')}
                onChange={(next) => patchSettings({ agent: { ...agent, enabled: next } })}
              />
            </div>
            <div className="row">
              <span className="row-icon">
                <Icon name="arrow-right" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.agent.endpoint')}</div>
                <input
                  className="input mono"
                  aria-label={t('settings.agent.endpoint')}
                  placeholder="https://agents.example.com/messages"
                  value={agent.endpoint}
                  onChange={(event) => patchSettings({ agent: { ...agent, endpoint: event.target.value } })}
                />
                <div className="env-row">
                  <input
                    className="input mono"
                    aria-label={t('settings.agent.tokenEnv')}
                    placeholder={t('settings.agent.tokenEnv')}
                    value={agent.tokenEnv ?? ''}
                    onChange={(event) =>
                      patchSettings({ agent: { ...agent, tokenEnv: event.target.value || undefined } })
                    }
                  />
                  <input
                    className="input mono"
                    aria-label={t('settings.agent.secretEnv')}
                    placeholder={t('settings.agent.secretEnv')}
                    value={agent.secretEnv ?? ''}
                    onChange={(event) =>
                      patchSettings({ agent: { ...agent, secretEnv: event.target.value || undefined } })
                    }
                  />
                </div>
                {testResult ? (
                  <div className="row-sub" role="status">
                    {testResult}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="button small"
                disabled={dirty || !saved.settings.agent?.endpoint}
                title={dirty ? t('settings.agent.saveFirst') : undefined}
                onClick={testAgent}
              >
                {t('settings.agent.test')}
              </button>
            </div>
            <div className="row">
              <span className="row-icon">
                <Icon name="plug" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.agent.mcpTitle')}</div>
                <div className="row-sub">{t('settings.agent.mcpHint')}</div>
                <code className="inline-code">{config.mcpUrl}</code>
              </div>
              <button
                type="button"
                className="button small"
                onClick={async () => {
                  await navigator.clipboard.writeText(config.mcpUrl)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1800)
                }}
              >
                <Icon name={copied ? 'check' : 'copy'} size={15} />
                {copied ? t('common.copied') : t('common.copy')}
              </button>
            </div>
          </div>
        </Section>

        <Section title={t('settings.rotation.title')} hint={t('settings.rotation.hint')}>
          <div className="rotation-list">
            {rotationPeople.map(({ member, person }) => (
              <div className="person-chip" key={member.personId}>
                <span className="avatar" aria-hidden="true">
                  {(person?.name ?? member.personId).slice(0, 2).toUpperCase()}
                </span>
                {person?.name ?? member.personId}
                <label className="away">
                  <Icon name="clock" size={14} />
                  <span className="visually-hidden">{t('settings.rotation.away')}</span>
                  <input
                    type="date"
                    value={member.awayUntil?.slice(0, 10) ?? ''}
                    onChange={(event) =>
                      patchSettings({
                        rotation: settings.rotation.map((item) =>
                          item.personId === member.personId
                            ? { ...item, awayUntil: event.target.value || undefined }
                            : item,
                        ),
                      })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="icon-button tiny"
                  aria-label={`${t('common.remove')}: ${person?.name ?? member.personId}`}
                  onClick={() =>
                    patchSettings({
                      rotation: settings.rotation.filter((item) => item.personId !== member.personId),
                    })
                  }
                >
                  <Icon name="x" size={13} />
                </button>
              </div>
            ))}
            {addable.length > 0 ? (
              <select
                className="input narrow"
                aria-label={t('settings.rotation.add')}
                value=""
                onChange={(event) =>
                  event.target.value &&
                  patchSettings({ rotation: [...settings.rotation, { personId: event.target.value }] })
                }
              >
                <option value="">+ {t('settings.rotation.add')}</option>
                {addable.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </Section>

        <Section title={t('settings.rules.title')} hint={t('settings.rules.hint')}>
          <div className="list">
            <RuleRow
              icon="alarm"
              title={t('settings.rules.nudge')}
              enabled={settings.rules.nudgeAfterDays !== undefined}
              onToggle={(next) =>
                patchRules({
                  nudgeAfterDays: next ? 2 : undefined,
                  nudgeAtHour: next ? (settings.rules.nudgeAtHour ?? 9) : settings.rules.nudgeAtHour,
                })
              }
              template={t('settings.rules.nudgeText')}
              slots={{
                hour: (
                  <NumberInput
                    label="h"
                    value={settings.rules.nudgeAtHour ?? 9}
                    min={0}
                    max={23}
                    onChange={(value) => patchRules({ nudgeAtHour: value })}
                  />
                ),
                days: (
                  <NumberInput
                    label="d"
                    value={settings.rules.nudgeAfterDays ?? 2}
                    min={0}
                    max={365}
                    onChange={(value) => patchRules({ nudgeAfterDays: value })}
                  />
                ),
              }}
              extra={
                <label className="inline-label">
                  {t('settings.rules.timeZone')}
                  <input
                    className="input narrow mono"
                    value={settings.rules.timeZone ?? ''}
                    onChange={(event) => patchRules({ timeZone: event.target.value || undefined })}
                  />
                </label>
              }
            />
            <RuleRow
              icon="bell"
              title={t('settings.rules.reply')}
              enabled={Boolean(settings.rules.notifyOwnerOnReply)}
              onToggle={(next) => patchRules({ notifyOwnerOnReply: next })}
              template={t('settings.rules.replyText')}
              slots={{}}
            />
            <RuleRow
              icon="hourglass"
              title={t('settings.rules.autoClose')}
              enabled={settings.rules.autoCloseAfterBusinessDays !== undefined}
              onToggle={(next) => patchRules({ autoCloseAfterBusinessDays: next ? 3 : undefined })}
              template={t('settings.rules.autoCloseText')}
              slots={{
                days: (
                  <NumberInput
                    label="d"
                    value={settings.rules.autoCloseAfterBusinessDays ?? 3}
                    min={0}
                    max={365}
                    onChange={(value) => patchRules({ autoCloseAfterBusinessDays: value })}
                  />
                ),
              }}
            />
            <RuleRow
              icon="question"
              title={t('settings.rules.stillNeeded')}
              enabled={settings.rules.stillNeededAfterDays !== undefined}
              onToggle={(next) => patchRules({ stillNeededAfterDays: next ? 14 : undefined })}
              template={t('settings.rules.stillNeededText')}
              slots={{
                days: (
                  <NumberInput
                    label="d"
                    value={settings.rules.stillNeededAfterDays ?? 14}
                    min={0}
                    max={365}
                    onChange={(value) => patchRules({ stillNeededAfterDays: value })}
                  />
                ),
              }}
            />
          </div>
        </Section>
      </div>
      {tokensOpen ? (
        <TokensSheet boardId={boardId} onClose={() => setTokensOpen(false)} onChange={tokens.reload} />
      ) : null}
    </>
  )
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-label">
        <h3>{title}</h3>
        <p>{hint}</p>
      </div>
      <div>{children}</div>
    </section>
  )
}

function NumberInput({
  value,
  min,
  max,
  label,
  onChange,
}: {
  value: number
  min: number
  max: number
  label: string
  onChange: (value: number) => void
}) {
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
  template,
  slots,
  extra,
}: {
  icon: IconName
  title: string
  enabled: boolean
  onToggle: (next: boolean) => void
  template: string
  slots: Record<string, ReactNode>
  extra?: ReactNode
}) {
  return (
    <div className="row">
      <span className="row-icon">
        <Icon name={icon} size={15} />
      </span>
      <div>
        <div className="row-title">{title}</div>
        <div className="row-sub">
          <Template template={template} slots={slots} />
        </div>
        {enabled ? extra : null}
      </div>
      <Toggle checked={enabled} label={title} onChange={onToggle} />
    </div>
  )
}

function OptionsInput({
  options,
  onChange,
}: {
  options: { value: string; label: string }[]
  onChange: (options: { value: string; label: string }[]) => void
}) {
  const { t } = useI18n()
  const joined = options.map((option) => option.label).join(', ')
  const [text, setText] = useState(joined)
  useEffect(() => setText(joined), [joined])

  const commit = () => {
    const labels = text
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean)
    const next: { value: string; label: string }[] = []
    for (const label of labels) {
      const existing = options.find((option) => option.label === label)
      const value =
        existing?.value ??
        optionValue(label, [...options.map((option) => option.value), ...next.map((option) => option.value)])
      next.push({ value, label })
    }
    if (next.length > 0) onChange(next)
    else setText(joined)
  }

  return (
    <input
      className="input small-input"
      aria-label={t('settings.fields.options')}
      placeholder={t('settings.fields.options')}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
    />
  )
}
