import { type BoardSettings, type Resolution, STAGES, type Stage } from './types.js'

type StageSettings = Pick<BoardSettings, 'stages' | 'resolutionLabels'>

export function stageOrder(settings: StageSettings | undefined): readonly Stage[] {
  return settings?.stages?.map((stage) => stage.key) ?? STAGES
}

export function stageLabelOf(settings: StageSettings | undefined, stage: Stage): string | undefined {
  return settings?.stages?.find((candidate) => candidate.key === stage)?.label
}

export function resolutionLabelOf(
  settings: StageSettings | undefined,
  resolution: Resolution,
): string | undefined {
  return settings?.resolutionLabels?.[resolution]
}
