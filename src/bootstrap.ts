import { readFileSync } from 'node:fs'
import { createBoard, getBoard, updateBoard } from './domain/boards.js'
import type { BoardSettings } from './domain/types.js'

interface BootstrapBoard {
  id: string
  name: string
  prefix: string
  description?: string
  nextNumber?: number
  settings: BoardSettings
}

export function bootstrapBoards(path: string): void {
  const boards = JSON.parse(readFileSync(path, 'utf8')) as { boards: BootstrapBoard[] }
  for (const board of boards.boards) {
    if (getBoard(board.id)) {
      updateBoard(board.id, { name: board.name, description: board.description, settings: board.settings })
      continue
    }
    createBoard(board)
  }
}
