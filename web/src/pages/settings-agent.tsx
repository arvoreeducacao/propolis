import { useId, useState } from 'react'
import { api, type Board } from '../api.js'
import { Icon } from '../components/icons.js'
import { AgentAvatar, Toggle } from '../components/ui.js'
import { useAppData } from '../data.js'
import { isHttpUrl } from '../format.js'
import { useI18n } from '../i18n.js'

type Agent = NonNullable<Board['settings']['agent']>

interface TestState {
  state: 'idle' | 'running' | 'ok' | 'bad'
  text?: string
}

export function AgentSection({
  boardId,
  agent,
  canTest,
  onChange,
}: {
  boardId: string
  agent: Agent
  canTest: boolean
  onChange: (next: Agent) => void
}) {
  const { t } = useI18n()
  const { config } = useAppData()
  const id = useId()
  const [advanced, setAdvanced] = useState(false)
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [copied, setCopied] = useState(false)
  const patch = (next: Partial<Agent>) => onChange({ ...agent, ...next })
  const picture = isHttpUrl(agent.slackIconUrl) ? agent.slackIconUrl : undefined

  const runTest = async () => {
    setTest({ state: 'running' })
    try {
      const result = await api<{ ok: boolean; status: number }>(
        `/boards/${encodeURIComponent(boardId)}/agent/test`,
        { method: 'POST' },
      )
      if (result.status === 0) setTest({ state: 'bad', text: t('settings.agent.failed') })
      else
        setTest({
          state: result.ok ? 'ok' : 'bad',
          text: t(result.ok ? 'settings.agent.ok' : 'settings.agent.badStatus', { status: result.status }),
        })
    } catch {
      setTest({ state: 'bad', text: t('settings.agent.failed') })
    }
  }

  return (
    <div className="list">
      <div className="row agent-head">
        <AgentAvatar imageUrl={picture} size="xl" />
        <div>
          <input
            className="input"
            aria-label={t('settings.agent.name')}
            placeholder={t('settings.agent.namePlaceholder')}
            value={agent.name}
            onChange={(event) => patch({ name: event.target.value })}
          />
          <div className="row-sub">{t('settings.agent.enable')}</div>
        </div>
        <Toggle
          checked={agent.enabled}
          label={t('settings.agent.title')}
          onChange={(enabled) => patch({ enabled })}
        />
      </div>
      {agent.enabled ? (
        <div className="agent-form">
          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-endpoint`}>
              {t('settings.agent.endpoint')}
            </label>
            <div className="inline-fields">
              <input
                id={`${id}-endpoint`}
                className="input mono"
                placeholder="https://agents.example.com/messages"
                value={agent.endpoint}
                onChange={(event) => {
                  setTest({ state: 'idle' })
                  patch({ endpoint: event.target.value })
                }}
              />
              <button
                type="button"
                className="button small"
                disabled={!canTest || test.state === 'running'}
                onClick={runTest}
              >
                {test.state === 'running' ? t('settings.agent.testing') : t('settings.agent.test')}
              </button>
            </div>
            {test.text ? (
              <div className={`test-result ${test.state}`} role="status">
                <span className="test-dot" />
                {test.text}
              </div>
            ) : !canTest && agent.endpoint ? (
              <div className="field-hint">{t('settings.agent.saveFirst')}</div>
            ) : null}
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-model`}>
              {t('settings.agent.model')}
            </label>
            <input
              id={`${id}-model`}
              className="input mono"
              placeholder="support-agent"
              value={agent.model ?? ''}
              onChange={(event) => {
                setTest({ state: 'idle' })
                patch({ model: event.target.value.trim() || undefined })
              }}
            />
            <div className="field-hint">{t('settings.agent.modelHint')}</div>
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor={`${id}-picture`}>
              {t('settings.agent.picture')}
            </label>
            <input
              id={`${id}-picture`}
              className="input mono"
              placeholder="https://"
              inputMode="url"
              value={agent.slackIconUrl ?? ''}
              onChange={(event) => patch({ slackIconUrl: event.target.value.trim() || undefined })}
            />
            <div className="field-hint">{t('settings.agent.pictureHint')}</div>
          </div>

          <button
            type="button"
            className="disclosure"
            aria-expanded={advanced}
            aria-controls={`${id}-advanced`}
            onClick={() => setAdvanced(!advanced)}
          >
            <Icon name="caret-right" size={12} />
            {t('settings.agent.advanced')}
          </button>
          {advanced ? (
            <div className="advanced-fields" id={`${id}-advanced`}>
              <p className="field-hint wide">{t('settings.agent.advancedHint')}</p>
              <div className="form-field">
                <label className="form-label" htmlFor={`${id}-token`}>
                  {t('settings.agent.tokenEnv')}
                </label>
                <input
                  id={`${id}-token`}
                  className="input mono"
                  placeholder="PROPOLIS_AGENT_TOKEN"
                  value={agent.tokenEnv ?? ''}
                  onChange={(event) => patch({ tokenEnv: event.target.value.trim() || undefined })}
                />
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor={`${id}-secret`}>
                  {t('settings.agent.secretEnv')}
                </label>
                <input
                  id={`${id}-secret`}
                  className="input mono"
                  placeholder="PROPOLIS_AGENT_SECRET"
                  value={agent.secretEnv ?? ''}
                  onChange={(event) => patch({ secretEnv: event.target.value.trim() || undefined })}
                />
              </div>
              <div className="form-field wide">
                <label className="form-label" htmlFor={`${id}-slack-name`}>
                  {t('settings.agent.slackUsername')}
                </label>
                <input
                  id={`${id}-slack-name`}
                  className="input"
                  placeholder={agent.name || t('settings.agent.namePlaceholder')}
                  value={agent.slackUsername ?? ''}
                  onChange={(event) => patch({ slackUsername: event.target.value || undefined })}
                />
                <div className="field-hint">{t('settings.agent.slackUsernameHint')}</div>
              </div>
              <div className="form-field wide">
                <label className="form-label" htmlFor={`${id}-reply-mode`}>
                  {t('settings.agent.replyMode')}
                </label>
                <select
                  id={`${id}-reply-mode`}
                  className="input"
                  value={agent.replyMode ?? 'output'}
                  onChange={(event) =>
                    patch({ replyMode: event.target.value === 'tool' ? 'tool' : 'output' })
                  }
                >
                  <option value="output">{t('settings.agent.replyModeOutput')}</option>
                  <option value="tool">{t('settings.agent.replyModeTool')}</option>
                </select>
                <div className="field-hint">{t('settings.agent.replyModeHint')}</div>
              </div>
              <div className="form-field wide">
                <label className="form-label" htmlFor={`${id}-triage`}>
                  {t('settings.agent.triage')}
                </label>
                <div className="inline-fields">
                  <input
                    id={`${id}-triage`}
                    className="input mono"
                    placeholder="gpt-5-nano"
                    value={agent.triage?.model ?? ''}
                    onChange={(event) => {
                      const model = event.target.value.trim()
                      patch({
                        triage: model
                          ? { ...agent.triage, enabled: agent.triage?.enabled ?? true, model }
                          : undefined,
                      })
                    }}
                  />
                  <Toggle
                    checked={Boolean(agent.triage?.enabled)}
                    label={t('settings.agent.triage')}
                    onChange={(enabled) => {
                      if (agent.triage) patch({ triage: { ...agent.triage, enabled } })
                    }}
                  />
                </div>
                <div className="field-hint">{t('settings.agent.triageHint')}</div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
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
  )
}
