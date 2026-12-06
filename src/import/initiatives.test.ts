import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import { getTask, listMilestones, listStreams, listTaskEvents } from '../domain/initiatives.js'
import { findPersonByEmail, upsertSlackPerson } from '../domain/people.js'
import { importInitiatives, parseInitiativesFile } from './initiatives.js'

const file = {
  schemaVersion: 1,
  people: [
    { email: 'ana@example.com', name: 'Ana' },
    { email: 'bia@example.com', name: 'Bia' },
  ],
  initiatives: [
    {
      id: 'reader-revamp',
      name: 'Reader Revamp',
      description: 'Notes',
      startsOn: '2030-01-07',
      endsOn: '2030-02-15',
      createdBy: 'ana@example.com',
      createdAt: '2029-12-20T12:00:00.000Z',
      links: [{ url: 'https://example.com/plan', title: 'Plan' }],
      streams: [{ key: 's1', name: 'Profile', color: '#3A9D74' }],
      tasks: [
        {
          number: 4,
          stream: 's1',
          title: 'Profile page',
          status: 'doing',
          owner: 'bia@example.com',
          week: '2030-01-07',
          checklist: [{ text: 'Empty state', done: true }],
          requests: ['REQ-1'],
          createdAt: '2030-01-02T10:00:00.000Z',
          events: [
            { kind: 'created', at: '2030-01-02T10:00:00.000Z', actor: 'ana@example.com' },
            {
              kind: 'changed',
              at: '2030-01-03T10:00:00.000Z',
              actor: 'bia@example.com',
              data: { field: 'status', from: 'todo', to: 'doing' },
            },
          ],
        },
      ],
    },
  ],
  milestones: [{ title: 'Demo', dueOn: '2030-01-11', owner: 'ana@example.com', status: 'on_track' }],
}

describe('initiatives import', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
  })

  it('imports initiatives, keeps task numbers and history, and verifies the counts', () => {
    upsertSlackPerson({ slackUserId: 'U1', name: 'Ana Silva', email: 'ana@example.com' })
    const report = importInitiatives(parseInitiativesFile(file))
    expect(report.verified).toBe(true)
    expect(report.people).toEqual({ matched: 1, created: 1 })
    const task = getTask('reader-revamp', 'T-4')
    expect(task).toEqual(
      expect.objectContaining({
        title: 'Profile page',
        status: 'doing',
        ownerId: findPersonByEmail('bia@example.com')?.id,
        requestIds: ['REQ-1'],
        createdAt: '2030-01-02T10:00:00.000Z',
      }),
    )
    expect(listTaskEvents(task?.id as string).map((event) => [event.kind, event.origin])).toEqual([
      ['created', 'import'],
      ['changed', 'import'],
    ])
    expect(listStreams('reader-revamp')[0]?.color).toBe('#3A9D74')
    expect(listMilestones()[0]?.ownerId).toBe('slack:U1')
  })

  it('skips what is already there on a second run', () => {
    importInitiatives(parseInitiativesFile(file))
    const again = importInitiatives(parseInitiativesFile(file))
    expect(again.initiatives).toEqual({ imported: 0, skipped: 1 })
    expect(again.milestones).toEqual({ imported: 0, skipped: 1 })
    expect(again.verified).toBe(true)
  })

  it('rejects a file with an unknown task status', () => {
    const broken = structuredClone(file)
    ;(broken.initiatives[0]?.tasks[0] as { status: string }).status = 'free'
    expect(() => parseInitiativesFile(broken)).toThrow()
  })
})
