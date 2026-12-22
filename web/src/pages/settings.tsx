import { type ReactNode, useEffect, useState } from 'react'
import { ApiError, type ApiToken, api, type Board, type BoardView } from '../api.js'
import { Icon } from '../components/icons.js'
import { nextTypeColor, SwatchPicker } from '../components/swatch-picker.js'
import { Empty, SettingsSkeleton, Toggle } from '../components/ui.js'
import { useAppData } from '../data.js'
import { uniqueKey } from '../format.js'
import { useApi } from '../hooks.js'
import { useI18n } from '../i18n.js'
import { Link, useRouter } from '../router.js'
import { AgentSection } from './settings-agent.js'
import { FieldsSection } from './settings-fields.js'
import { RulesSection } from './settings-rules.js'
import { ChannelPicker, MembersEditor, PersonPicker, RotationEditor } from './settings-slack.js'
import { StagesSection } from './settings-stages.js'
import { TokensSheet } from './tokens-sheet.js'

type Settings = Board['settings']
type Rules = Settings['rules']

interface Draft {
  name: string
  description: string
  settings: Settings
}

function toDraft(board: Board): Draft {
  return { name: board.name, description: board.description, settings: structuredClone(board.settings) }
}

export function SettingsPage({ boardId }: { boardId: string }) {
  const { t, plural } = useI18n()
  const { reloadBoards } = useAppData()
  const { navigate } = useRouter()
  const loaded = useApi<BoardView>(`/boards/${encodeURIComponent(boardId)}`)
  const tokens = useApi<ApiToken[]>('/tokens')
  const [saved, setSaved] = useState<Board | undefined>(undefined)
  const [draft, setDraft] = useState<Draft | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [issues, setIssues] = useState<string[]>([])
  const [justSaved, setJustSaved] = useState(false)
  const [tokensOpen, setTokensOpen] = useState(false)

  useEffect(() => {
    if (loaded.data && !saved) {
      setSaved(loaded.data)
      setDraft(toDraft(loaded.data))
    }
  }, [loaded.data, saved])

  if (loaded.error || loaded.data?.canManage === false) return <Empty>{t('board.notFound')}</Empty>
  if (!draft || !saved) return <SettingsSkeleton />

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

        {settings.access ? (
          <Section title={t('settings.access.title')} hint={t('settings.access.hint')}>
            <MembersEditor
              members={settings.access.members}
              onChange={(members) => patchSettings({ access: { members } })}
            />
          </Section>
        ) : null}

        <Section title={t('settings.inputs.title')} hint={t('settings.inputs.hint')}>
          <div className="list">
            <div className="row">
              <span className="row-icon">
                <Icon name="slack" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.slack.title')}</div>
                <div className="row-sub">
                  {t(settings.access ? 'settings.slack.privateHint' : 'settings.slack.hint')}
                </div>
              </div>
              <ChannelPicker
                value={settings.inputs.slackChannelId}
                privateOnly={Boolean(settings.access)}
                onChange={(slackChannelId) =>
                  patchSettings({ inputs: { ...settings.inputs, slackChannelId } })
                }
              />
            </div>
            {settings.agent?.enabled && settings.inputs.slackChannelId?.trim() ? (
              <div className="row">
                <span className="row-icon">
                  <Icon name="slack" size={15} />
                </span>
                <div>
                  <div className="row-title">{t('settings.threadReplies.title')}</div>
                  <div className="row-sub">{t('settings.threadReplies.hint')}</div>
                </div>
                <Toggle
                  checked={settings.inputs.slackThreadReplies === true}
                  label={t('settings.threadReplies.title')}
                  onChange={(next) =>
                    patchSettings({
                      inputs: { ...settings.inputs, slackThreadReplies: next || undefined },
                    })
                  }
                />
              </div>
            ) : null}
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
            {settings.inputs.slackDirectMessages && settings.inputs.slackChannelId?.trim() ? (
              <div className="row">
                <span className="row-icon">
                  <Icon name="slack" size={15} />
                </span>
                <div>
                  <div className="row-title">{t('settings.dmChannel.title')}</div>
                  <div className="row-sub">{t('settings.dmChannel.hint')}</div>
                </div>
                <Toggle
                  checked={settings.inputs.slackDirectMessagesInChannel !== false}
                  label={t('settings.dmChannel.title')}
                  onChange={(next) =>
                    patchSettings({ inputs: { ...settings.inputs, slackDirectMessagesInChannel: next } })
                  }
                />
              </div>
            ) : null}
            <div className="row">
              <span className="row-icon">
                <Icon name="file" size={15} />
              </span>
              <div>
                <div className="row-title">{t('settings.form.title')}</div>
                <div className="row-sub">{t('settings.form.hint')}</div>
                {settings.inputs.form !== false ? <FormLink boardId={boardId} /> : null}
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
              <div className="row edit-row type-row" key={type.key}>
                <SwatchPicker
                  value={type.color}
                  label={`${t('settings.types.color')}: ${type.label}`}
                  onChange={(color) =>
                    patchSettings({
                      types: settings.types.map((item, position) =>
                        position === index ? { ...item, color } : item,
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
                <PersonPicker
                  value={type.ownerId}
                  label={`${t('settings.types.owner')}: ${type.label}`}
                  emptyLabel={t('settings.types.noOwner')}
                  onChange={(ownerId) =>
                    patchSettings({
                      types: settings.types.map((item, position) => {
                        if (position !== index) return item
                        const { ownerId: _previous, ...rest } = item
                        return ownerId ? { ...rest, ownerId } : rest
                      }),
                    })
                  }
                />
                <button
                  type="button"
                  className="icon-button type-remove"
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
                      color: nextTypeColor(settings.types.map((type) => type.color)),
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

        <Section title={t('settings.stages.title')} hint={t('settings.stages.hint')}>
          <StagesSection settings={settings} onChange={patchSettings} />
        </Section>

        <Section title={t('settings.fields.title')} hint={t('settings.fields.hint')}>
          <FieldsSection settings={settings} onChange={patchSettings} />
        </Section>

        <Section title={t('settings.agent.title')} hint={t('settings.agent.hint')}>
          <AgentSection
            boardId={boardId}
            agent={agent}
            canTest={!dirty && Boolean(saved.settings.agent?.endpoint)}
            onChange={(next) => patchSettings({ agent: next })}
          />
        </Section>

        <Section title={t('settings.rotation.title')} hint={t('settings.rotation.hint')}>
          <RotationEditor rotation={settings.rotation} onChange={(rotation) => patchSettings({ rotation })} />
        </Section>

        <Section title={t('settings.rules.title')} hint={t('settings.rules.hint')}>
          <RulesSection rules={settings.rules} onChange={patchRules} />
        </Section>
      </div>
      {tokensOpen ? (
        <TokensSheet boardId={boardId} onClose={() => setTokensOpen(false)} onChange={tokens.reload} />
      ) : null}
    </>
  )
}

function FormLink({ boardId }: { boardId: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const link = `${window.location.origin}/b/${encodeURIComponent(boardId)}/new`
  return (
    <div className="share-link">
      <Icon name="link" size={13} />
      <a className="share-link-url" href={link} target="_blank" rel="noreferrer">
        {link.replace(/^https?:\/\//, '')}
      </a>
      <button
        type="button"
        className="button tiny"
        aria-label={t('settings.form.copyLink')}
        onClick={async () => {
          await navigator.clipboard.writeText(link)
          setCopied(true)
          setTimeout(() => setCopied(false), 1800)
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} size={13} />
        {copied ? t('common.copied') : t('common.copy')}
      </button>
    </div>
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
