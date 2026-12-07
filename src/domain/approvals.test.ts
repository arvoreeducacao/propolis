import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { decideApproval, findApproval, mayApprove, requestApproval } from './approvals.js'
import { createBoard, defaultSettings, updateBoard } from './boards.js'
import { clearRequestEventListeners, onRequestEvent } from './events.js'
import { upsertSlackPerson } from './people.js'
import { assignOwner, changeStage, createRequest, listActivities } from './requests.js'
import type { RequestEvent } from './types.js'

const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

const OWNER = 'slack:U0000000010'
const OPERATOR = 'slack:U0000000011'
const OUTSIDER = 'slack:U0000000012'

function setup(ownerId?: string): string {
  const request = createRequest({ boardId: 'tech', title: 'Fix the data', requesterId: 'slack:U0000000001' })
  if (ownerId) assignOwner({ requestId: request.id, ownerId })
  return request.id
}

function ask(requestId: string) {
  return requestApproval({
    requestId,
    title: 'Change one row',
    text: 'Sets the name back on one record.',
    linkUrl: 'https://example.com/change/1',
    linkLabel: 'Change 1',
    subject: { change: 1, revision: 'abc' },
    requestedBy: 'helper',
  })
}

describe('approvals', () => {
  let events: RequestEvent[]

  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    events = []
    onRequestEvent((event) => {
      events.push(event)
    })
    upsertSlackPerson({ slackUserId: 'U0000000010', name: 'Owner' })
    upsertSlackPerson({ slackUserId: 'U0000000011', name: 'Operator' })
    upsertSlackPerson({ slackUserId: 'U0000000012', name: 'Outsider' })
    createBoard({
      id: 'tech',
      name: 'Tech',
      prefix: 'REQ-',
      settings: {
        ...defaultSettings(),
        rotation: [{ personId: OWNER }],
        rules: { ...defaultSettings().rules, operators: [OPERATOR] },
      },
    })
  })

  it('lets the rotation and the operators approve, and nobody else', () => {
    expect(mayApprove('tech', OWNER)).toBe(true)
    expect(mayApprove('tech', OPERATOR)).toBe(true)
    expect(mayApprove('tech', OUTSIDER)).toBe(false)
    expect(mayApprove('tech', undefined)).toBe(false)
    expect(mayApprove('missing', OWNER)).toBe(false)
  })

  it('refuses a request without an owner on the board team', () => {
    expect(() => ask(setup())).toThrow(/has no owner on the board team/)
    expect(() => ask(setup(OUTSIDER))).toThrow(/has no owner on the board team/)
  })

  it('refuses a closed request', () => {
    const id = setup(OWNER)
    changeStage({ requestId: id, stage: 'done', resolution: 'resolved' })
    expect(() => ask(id)).toThrow(/is closed/)
  })

  it('records a pending approval for the owner', () => {
    const id = setup(OWNER)
    const approval = ask(id)
    expect(approval).toMatchObject({
      requestId: id,
      status: 'pending',
      title: 'Change one row',
      approverId: OWNER,
      requestedBy: 'helper',
      subject: { change: 1, revision: 'abc' },
    })
    expect(findApproval(id, approval.approvalId)?.status).toBe('pending')
    expect(findApproval(id, 'missing')).toBeUndefined()
  })

  it('records the decision of the owner once and emits it', async () => {
    const id = setup(OWNER)
    const approval = ask(id)
    const outcome = decideApproval({
      requestId: id,
      approvalId: approval.approvalId,
      actorId: OWNER,
      decision: 'approved',
    })
    expect(outcome.result).toBe('decided')
    expect(findApproval(id, approval.approvalId)).toMatchObject({ status: 'approved', decidedBy: OWNER })
    await flush()
    const emitted = events.filter((event) => event.name === 'request.approval_decided')
    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.activity).toMatchObject({
      kind: 'approval_decided',
      actorId: OWNER,
      voice: 'team',
      origin: 'slack',
      data: { approvalId: approval.approvalId, decision: 'approved', title: 'Change one row' },
    })
  })

  it('ignores a second click, even with the other button', () => {
    const id = setup(OWNER)
    const approval = ask(id)
    decideApproval({ requestId: id, approvalId: approval.approvalId, actorId: OWNER, decision: 'declined' })
    const again = decideApproval({
      requestId: id,
      approvalId: approval.approvalId,
      actorId: OWNER,
      decision: 'approved',
    })
    expect(again.result).toBe('already_decided')
    expect(findApproval(id, approval.approvalId)?.status).toBe('declined')
    expect(listActivities(id).filter((activity) => activity.kind === 'approval_decided')).toHaveLength(1)
  })

  it('refuses anyone but the owner, operators included, and changes nothing', async () => {
    const id = setup(OWNER)
    const approval = ask(id)
    for (const actorId of [OPERATOR, OUTSIDER, undefined]) {
      const outcome = decideApproval({
        requestId: id,
        approvalId: approval.approvalId,
        actorId,
        decision: 'approved',
      })
      expect(outcome.result).toBe('not_allowed')
    }
    expect(findApproval(id, approval.approvalId)?.status).toBe('pending')
    await flush()
    expect(events.some((event) => event.name === 'request.approval_decided')).toBe(false)
  })

  it('refuses an owner who left the board team', () => {
    const id = setup(OWNER)
    const approval = ask(id)
    updateBoard('tech', { settings: defaultSettings() })
    const outcome = decideApproval({
      requestId: id,
      approvalId: approval.approvalId,
      actorId: OWNER,
      decision: 'approved',
    })
    expect(outcome.result).toBe('not_allowed')
  })

  it('refuses a decision on a closed request and an unknown approval', () => {
    const id = setup(OWNER)
    const approval = ask(id)
    expect(
      decideApproval({ requestId: id, approvalId: 'missing', actorId: OWNER, decision: 'approved' }).result,
    ).toBe('not_found')
    changeStage({ requestId: id, stage: 'done', resolution: 'resolved' })
    expect(
      decideApproval({ requestId: id, approvalId: approval.approvalId, actorId: OWNER, decision: 'approved' })
        .result,
    ).toBe('closed')
  })
})
