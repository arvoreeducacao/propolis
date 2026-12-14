import type {
  Initiative,
  InitiativeTask,
  Milestone,
  Stream,
  TaskEvent,
} from '../../src/domain/initiatives.js'
import type { Activity, Board, Person, Request } from '../../src/domain/types.js'

export type { Activity, Board, Request }
export type {
  ChecklistItem,
  Initiative,
  InitiativeLink,
  InitiativeStatus,
  InitiativeTask,
  Milestone,
  MilestoneStatus,
  Stream,
  TaskEvent,
  TaskStatus,
} from '../../src/domain/initiatives.js'

export interface InitiativeWithCounts extends Initiative {
  openCount: number
  taskCount: number
}

export interface InitiativeDetail {
  initiative: InitiativeWithCounts
  streams: Stream[]
  tasks: InitiativeTask[]
  milestones: Milestone[]
}

export interface LinkedRequest {
  id: string
  boardId?: string
  title?: string
  stage?: Request['stage']
  ownerId?: string
  missing?: true
}

export interface TaskDetail {
  task: InitiativeTask
  initiative: Initiative
  streams: Stream[]
  events: TaskEvent[]
  requests: LinkedRequest[]
}

export interface PublicPerson {
  id: string
  name: string
  email?: string
  avatarUrl?: string
  slackUserId?: string
}

export interface Me extends PublicPerson {
  slackConnected: boolean
}

export interface BoardWithCount extends Board {
  openCount: number
}

export interface BoardsResponse {
  boards: BoardWithCount[]
  mine: number
}

export interface RequestDetail {
  request: Request
  activities: Activity[]
  board?: Board
  movedFrom?: { id: string; boardId: string; title: string }
}

export interface AppConfig {
  locale: 'en' | 'pt-BR'
  mcpUrl: string
  imageUploads?: boolean
}

export interface ApiToken {
  id: string
  name: string
  boardId?: string
  createdAt: string
  revokedAt?: string
}

export type { Person }

export interface KnowledgeSummary {
  id: string
  boardId: string
  title: string
  summary: string
  chars: number
  updatedBy?: string
  updatedAt: string
}

export interface KnowledgeDocument {
  id: string
  boardId: string
  title: string
  summary: string
  body: string
  createdBy?: string
  updatedBy?: string
  createdAt: string
  updatedAt: string
}

export class ApiError extends Error {
  status: number
  issues: string[]

  constructor(status: number, code: string, issues: string[] = []) {
    super(code)
    this.status = status
    this.issues = issues
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const form = init.body instanceof FormData ? init.body : undefined
  const response = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: init.body === undefined || form ? undefined : { 'content-type': 'application/json' },
    body: form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    credentials: 'same-origin',
  })
  if (response.status === 204) return undefined as T
  const payload = (await response.json().catch(() => ({}))) as { error?: string; issues?: string[] }
  if (!response.ok) throw new ApiError(response.status, payload.error ?? 'request_failed', payload.issues)
  return payload as T
}
