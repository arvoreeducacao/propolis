import type { Board } from '../api.js'
import { Icon } from '../components/icons.js'
import { StageGlyph } from '../components/ui.js'
import { STAGES, type StageName } from '../format.js'
import { useI18n } from '../i18n.js'
import { RESOLUTIONS, stagesOf } from '../stages.js'

type Settings = Board['settings']

export function StagesSection({
  settings,
  onChange,
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
}) {
  const { t } = useI18n()
  const order = stagesOf({ settings } as Board)
  const labelOf = (stage: StageName) =>
    settings.stages?.find((candidate) => candidate.key === stage)?.label ?? t(`stage.${stage}`)
  const current = order.map((key) => ({ key, label: labelOf(key) }))
  const custom = Boolean(settings.stages || settings.resolutionLabels)

  const rename = (stage: StageName, label: string) =>
    onChange({ stages: current.map((item) => (item.key === stage ? { ...item, label } : item)) })

  const move = (index: number, step: -1 | 1) => {
    const stages = [...current]
    const [moved] = stages.splice(index, 1)
    if (moved) stages.splice(index + step, 0, moved)
    onChange({ stages })
  }

  return (
    <div className="list">
      {current.map((stage, index) => {
        const fixed = index === 0 || index === current.length - 1
        return (
          <div className="row edit-row stage-row" key={stage.key}>
            <span className="row-icon">
              <StageGlyph stage={STAGES[index] ?? stage.key} />
            </span>
            <input
              className="input"
              maxLength={40}
              aria-label={t('settings.stages.name', { stage: t(`stage.${stage.key}`) })}
              value={stage.label}
              onChange={(event) => rename(stage.key, event.target.value)}
              onBlur={() => {
                if (!stage.label.trim()) rename(stage.key, t(`stage.${stage.key}`))
              }}
            />
            <span className="stage-moves">
              {fixed ? null : (
                <>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={index === 1}
                    aria-label={t('settings.stages.up', { stage: stage.label })}
                    onClick={() => move(index, -1)}
                  >
                    <Icon name="caret-up" size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={index === current.length - 2}
                    aria-label={t('settings.stages.down', { stage: stage.label })}
                    onClick={() => move(index, 1)}
                  >
                    <Icon name="caret-down" size={15} />
                  </button>
                </>
              )}
            </span>
          </div>
        )
      })}
      <div className="stage-heading">{t('settings.stages.closing')}</div>
      {RESOLUTIONS.map((resolution) => (
        <div className="row edit-row stage-row" key={resolution}>
          <span className="row-icon">
            <Icon name="check-circle" size={15} />
          </span>
          <input
            className="input"
            maxLength={40}
            aria-label={t('settings.stages.resolution', { resolution: t(`resolution.${resolution}`) })}
            placeholder={t(`resolution.${resolution}`)}
            value={settings.resolutionLabels?.[resolution] ?? ''}
            onChange={(event) => {
              const { [resolution]: _previous, ...rest } = settings.resolutionLabels ?? {}
              const next = event.target.value ? { ...rest, [resolution]: event.target.value } : rest
              onChange({ resolutionLabels: Object.keys(next).length > 0 ? next : undefined })
            }}
          />
          <span className="stage-moves" />
        </div>
      ))}
      {custom ? (
        <button
          type="button"
          className="add-row"
          onClick={() => onChange({ stages: undefined, resolutionLabels: undefined })}
        >
          {t('settings.stages.reset')}
        </button>
      ) : null}
    </div>
  )
}
