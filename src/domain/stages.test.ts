import { beforeEach, describe, expect, it } from 'vitest'
import { buildBriefing } from '../agents/briefing.js'
import { openTestDatabase } from '../db/test-database.js'
import { boardSettingsSchema } from '../server/schemas.js'
import { createBoard, defaultSettings } from './boards.js'
import { createRequest, updateDetails } from './requests.js'
import { resolutionLabelOf, stageLabelOf, stageOrder } from './stages.js'
import { type BoardSettings, STAGES } from './types.js'

const stages: NonNullable<BoardSettings['stages']> = [
  { key: 'new', label: 'Received' },
  { key: 'investigating', label: 'Waiting for approval' },
  { key: 'waiting_requester', label: 'Scheduling' },
  { key: 'doing', label: 'Scheduled' },
  { key: 'done', label: 'Closed' },
]

const issues = (patch: Partial<BoardSettings>) => {
  const result = boardSettingsSchema.safeParse({ ...defaultSettings(), ...patch })
  return result.success ? [] : result.error.issues.map((issue) => issue.message)
}

describe('stages of a board', () => {
  beforeEach(() => openTestDatabase())

  it('uses the default order and no name of its own without settings', () => {
    expect(stageOrder(undefined)).toEqual(STAGES)
    expect(stageLabelOf(defaultSettings(), 'new')).toBeUndefined()
  })

  it('uses the order and the names of the board', () => {
    const settings = { stages, resolutionLabels: { resolved: 'Happened' } }
    expect(stageOrder(settings)).toEqual(['new', 'investigating', 'waiting_requester', 'doing', 'done'])
    expect(stageLabelOf(settings, 'doing')).toBe('Scheduled')
    expect(resolutionLabelOf(settings, 'resolved')).toBe('Happened')
    expect(resolutionLabelOf(settings, 'canceled')).toBeUndefined()
  })

  it('refuses a list that loses a stage or moves the ends', () => {
    expect(issues({ stages, resolutionLabels: { resolved: 'Happened' } })).toEqual([])
    expect(issues({ stages: stages.slice(1) })).not.toEqual([])
    expect(
      issues({ stages: [...stages.slice(0, 3), { key: 'new', label: 'Again' }, ...stages.slice(4)] }),
    ).toContain('each stage appears once')
    expect(issues({ stages: [...stages].reverse() })).toContain('new comes first and done comes last')
  })

  it('refuses a record field without a source, with a private address or an unknown target', () => {
    const field = { key: 'customer', label: 'Customer', kind: 'record' as const }
    expect(issues({ fields: [field] })).toContain('record needs a source')
    expect(issues({ fields: [{ ...field, source: { url: 'file:///etc/passwd' } }] })).not.toEqual([])
    expect(
      issues({
        fields: [{ ...field, source: { url: 'https://crm.example.com/x', idField: 'customer_id' } }],
      }),
    ).toContain('must fill another field of the board: customer_id')
    expect(
      issues({
        fields: [{ ...field, source: { url: 'https://crm.example.com/x', tokenEnv: 'SESSION_SECRET' } }],
      }),
    ).not.toEqual([])
  })

  it('tells the agent the key and the name of the stage', () => {
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-', settings: { ...defaultSettings(), stages } })
    const request = createRequest({ boardId: 'tech', title: 'Training', requesterId: 'slack:U1' })
    updateDetails({ requestId: request.id, priority: 'high' })
    const briefing = buildBriefing({ name: 'request.created', request } as never)
    expect(briefing).toContain('Stage: new, shown to people as "Received"')
  })
})
