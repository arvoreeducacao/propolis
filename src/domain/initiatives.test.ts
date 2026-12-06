import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, setDatabase } from '../db/database.js'
import {
  addChecklistItem,
  addStream,
  addTaskLink,
  commentTask,
  createInitiative,
  createMilestone,
  createTask,
  getTask,
  InitiativeError,
  linkRequest,
  listInitiatives,
  listMilestones,
  listTaskEvents,
  listTasks,
  parseTaskNumber,
  resolveInitiative,
  setChecklistItem,
  tasksForRequest,
  updateInitiative,
  updateTask,
  weekOf,
} from './initiatives.js'

describe('initiatives', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
  })

  it('creates an initiative with a slug from its name and finds it by name', () => {
    const first = createInitiative({ name: 'Reader Revamp', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const second = createInitiative({ name: 'Reader Revamp', startsOn: '2030-03-04', endsOn: '2030-03-29' })
    expect(first.id).toBe('reader-revamp')
    expect(second.id).toBe('reader-revamp-2')
    expect(resolveInitiative('reader revamp')?.id).toBe('reader-revamp')
    expect(() => createInitiative({ name: 'Bad', startsOn: '2030-02-01', endsOn: '2030-01-01' })).toThrow(
      InitiativeError,
    )
  })

  it('archives an initiative and keeps it out of the active list', () => {
    createInitiative({ name: 'Old', startsOn: '2030-01-07', endsOn: '2030-01-31' })
    const archived = updateInitiative('old', { status: 'archived' })
    expect(archived.archivedAt).toBeDefined()
    expect(listInitiatives({ status: 'active' })).toHaveLength(0)
    expect(updateInitiative('old', { status: 'active' }).archivedAt).toBeUndefined()
  })

  it('numbers tasks per initiative and stores the week as its Monday', () => {
    createInitiative({ name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    createInitiative({ name: 'Beta', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const a1 = createTask({ initiativeId: 'alpha', title: 'First', week: '2030-01-10' })
    const a2 = createTask({ initiativeId: 'alpha', title: 'Second' })
    const b1 = createTask({ initiativeId: 'beta', title: 'Other' })
    expect([a1.ref, a2.ref, b1.ref]).toEqual(['T-1', 'T-2', 'T-1'])
    expect(a1.week).toBe('2030-01-07')
    expect(weekOf('2030-01-13')).toBe('2030-01-07')
    expect(getTask('alpha', 'T-2')?.title).toBe('Second')
    expect(parseTaskNumber('t8')).toBe(8)
    expect(parseTaskNumber('x')).toBeUndefined()
  })

  it('records each change of a task in its history', () => {
    createInitiative({ name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const stream = addStream('alpha', { name: 'Profile' })
    const task = createTask(
      { initiativeId: 'alpha', title: 'Profile page' },
      { actorId: 'p1', origin: 'board' },
    )
    updateTask(task.id, { status: 'doing', ownerId: 'p1', streamId: stream.id }, { actorId: 'p1' })
    updateTask(task.id, { pullRequestUrl: 'https://github.com/acme/app/pull/7' })
    commentTask(task.id, 'Started', { actorId: 'p1' })
    const kinds = listTaskEvents(task.id).map((event) =>
      event.kind === 'changed' ? `changed:${String(event.data.field)}` : event.kind,
    )
    expect(kinds).toEqual([
      'created',
      'changed:status',
      'changed:ownerId',
      'changed:streamId',
      'pull_request',
      'comment',
    ])
    expect(listTasks({ ownerId: 'p1', open: true })).toHaveLength(1)
  })

  it('keeps a checklist, links and linked requests on a task', () => {
    createInitiative({ name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    const task = createTask({ initiativeId: 'alpha', title: 'Profile page' })
    addChecklistItem(task.id, 'Empty state')
    setChecklistItem(task.id, 0, true)
    addTaskLink(task.id, { url: 'https://example.com/spec', title: 'Spec' })
    addTaskLink(task.id, { url: 'https://example.com/spec', title: 'Again' })
    linkRequest(task.id, 'REQ-4')
    const stored = getTask('alpha', 1)
    expect(stored?.checklist).toEqual([{ text: 'Empty state', done: true }])
    expect(stored?.links).toEqual([{ url: 'https://example.com/spec', title: 'Spec' }])
    expect(stored?.requestIds).toEqual(['REQ-4'])
    expect(tasksForRequest('REQ-4').map((entry) => entry.ref)).toEqual(['T-1'])
  })

  it('lists milestones of an initiative together with the shared ones', () => {
    createInitiative({ name: 'Alpha', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    createInitiative({ name: 'Beta', startsOn: '2030-01-07', endsOn: '2030-02-15' })
    createMilestone({ title: 'Shared demo', dueOn: '2030-01-11' })
    createMilestone({ title: 'Alpha demo', dueOn: '2030-01-18', initiativeId: 'alpha' })
    createMilestone({ title: 'Beta demo', dueOn: '2030-01-18', initiativeId: 'beta' })
    expect(listMilestones({ initiativeId: 'alpha' }).map((milestone) => milestone.title)).toEqual([
      'Shared demo',
      'Alpha demo',
    ])
  })
})
