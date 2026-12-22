import { getBoard, listBoards } from './boards.js'
import type { InitiativeTask, TaskEvent } from './initiatives.js'
import type { Activity, ActivityKind, Board, Request } from './types.js'

export function isRestricted(board: Board): boolean {
  return board.settings.access !== undefined
}

export function managesBoard(board: Board, personId: string | undefined): boolean {
  if (!isRestricted(board)) return true
  return personId !== undefined && (board.settings.access?.members ?? []).includes(personId)
}

export function managesRequest(request: Request, personId: string | undefined): boolean {
  const board = getBoard(request.boardId)
  return !board || managesBoard(board, personId)
}

export function readsRequest(request: Request, personId: string | undefined): boolean {
  return (personId !== undefined && request.requesterId === personId) || managesRequest(request, personId)
}

export function restrictedBoardIds(): string[] {
  return listBoards()
    .filter(isRestricted)
    .map((board) => board.id)
}

export interface Visibility {
  personId?: string
  hiddenBoardIds: string[]
}

export function visibilityOf(personId: string | undefined): Visibility {
  return {
    personId,
    hiddenBoardIds: listBoards()
      .filter((board) => !managesBoard(board, personId))
      .map((board) => board.id),
  }
}

export function requestFor(request: Request, personId: string | undefined): Request {
  if (managesRequest(request, personId)) return request
  const { slack: _slack, movedFrom: _movedFrom, ...shown } = request
  return shown
}

type ReadsRequestId = (requestId: string) => boolean

export function taskFor(task: InitiativeTask, reads: ReadsRequestId): InitiativeTask {
  return { ...task, requestIds: task.requestIds.filter(reads) }
}

export function taskEventsFor(events: TaskEvent[], reads: ReadsRequestId): TaskEvent[] {
  return events.filter(({ data }) => typeof data.requestId !== 'string' || reads(data.requestId))
}

export function boardForRequester(board: Board): Board {
  const { inputs, types, stages, resolutionLabels, fields, defaultGroupBy, agent } = board.settings
  return {
    ...board,
    settings: {
      inputs: { form: inputs.form },
      types: types.map(({ ownerId: _ownerId, ...type }) => type),
      stages,
      resolutionLabels,
      fields: fields.map(({ source: _source, list, ...field }) => ({
        ...field,
        ...(list && {
          list: { ...list, columns: list.columns.map(({ guide: _guide, ...column }) => column) },
        }),
      })),
      defaultGroupBy,
      agent: agent && {
        enabled: agent.enabled,
        name: agent.name,
        endpoint: '',
        slackIconUrl: agent.slackIconUrl,
      },
      rotation: [],
      rules: {},
    },
  }
}

const REQUESTER_ACTIVITY: Partial<Record<ActivityKind, string[]>> = {
  created: ['title'],
  message: ['text', 'attachments', 'unreadableFiles', 'authorName'],
  stage_changed: ['from', 'to', 'resolution'],
  owner_changed: ['from', 'to'],
  moved: ['from', 'to'],
}

export function activitiesForRequester(activities: Activity[]): Activity[] {
  return activities.flatMap((activity) => {
    const shown = REQUESTER_ACTIVITY[activity.kind]
    if (!shown) return []
    const data = Object.fromEntries(Object.entries(activity.data).filter(([key]) => shown.includes(key)))
    return [{ ...activity, data }]
  })
}
