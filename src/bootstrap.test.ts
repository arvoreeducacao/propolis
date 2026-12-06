import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { bootstrapBoards } from './bootstrap.js'
import { openDatabase, setDatabase } from './db/database.js'
import { getBoard, updateBoard } from './domain/boards.js'

const settings = {
  inputs: { slackChannelId: 'C0000000001' },
  types: [{ key: 'bug', label: 'Bug', color: '#D65A44' }],
  fields: [],
  rotation: [],
  rules: {},
}

function file(boards: unknown[]): string {
  const path = join(mkdtempSync(join(tmpdir(), 'propolis-bootstrap-')), 'boards.json')
  writeFileSync(path, JSON.stringify({ boards }))
  return path
}

describe('bootstrapBoards', () => {
  beforeEach(() => {
    setDatabase(openDatabase(':memory:'))
  })

  it('creates the boards that do not exist yet', () => {
    bootstrapBoards(
      file([{ id: 'tech', name: 'Tech', prefix: 'REQ-', description: 'Tech requests', settings }]),
    )
    expect(getBoard('tech')).toMatchObject({ name: 'Tech', description: 'Tech requests' })
  })

  it('never overwrites a board that already exists', () => {
    const path = file([{ id: 'tech', name: 'Tech', prefix: 'REQ-', settings }])
    bootstrapBoards(path)
    const board = getBoard('tech')
    if (!board) throw new Error('board missing')
    updateBoard('tech', {
      name: 'Engineering',
      description: 'Edited in the settings page',
      settings: { ...board.settings, types: [{ key: 'question', label: 'Question', color: '#5B7FD6' }] },
    })

    bootstrapBoards(path)

    const after = getBoard('tech')
    expect(after?.name).toBe('Engineering')
    expect(after?.description).toBe('Edited in the settings page')
    expect(after?.settings.types.map((type) => type.key)).toEqual(['question'])
  })

  it('adds a new board from the file next to the existing ones', () => {
    bootstrapBoards(file([{ id: 'tech', name: 'Tech', prefix: 'REQ-', settings }]))
    bootstrapBoards(
      file([
        { id: 'tech', name: 'Renamed in the file', prefix: 'REQ-', settings },
        { id: 'it', name: 'IT', prefix: 'IT-', settings },
      ]),
    )
    expect(getBoard('tech')?.name).toBe('Tech')
    expect(getBoard('it')?.name).toBe('IT')
  })
})
