import { resolutionLabelOf, stageLabelOf, stageOrder } from '../../src/domain/stages.js'
import { RESOLUTIONS, type Resolution } from '../../src/domain/types.js'
import type { Board } from './api.js'
import { STAGES, type StageName } from './format.js'
import type { MessageKey } from './i18n.js'

type Translate = (key: MessageKey) => string

export { RESOLUTIONS }

export function stagesOf(board: Board | undefined): readonly StageName[] {
  return stageOrder(board?.settings)
}

export function glyphStage(board: Board | undefined, stage: StageName): StageName {
  return STAGES[stagesOf(board).indexOf(stage)] ?? stage
}

export function stageText(board: Board | undefined, stage: StageName, t: Translate): string {
  return stageLabelOf(board?.settings, stage) ?? t(`stage.${stage}`)
}

export function resolutionText(board: Board | undefined, resolution: Resolution, t: Translate): string {
  return resolutionLabelOf(board?.settings, resolution) ?? t(`resolution.${resolution}`)
}
