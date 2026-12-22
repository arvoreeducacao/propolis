export const STAGES = ['new', 'investigating', 'doing', 'waiting_requester', 'done'] as const

export type Stage = (typeof STAGES)[number]

export type Resolution = (typeof RESOLUTIONS)[number]

export type Priority = 'high' | 'medium' | 'low'

export const RESOLUTIONS = ['resolved', 'canceled', 'duplicate', 'unanswered'] as const

export interface StageLabel {
  key: Stage
  label: string
}

export type FieldKind = 'select' | 'text' | 'file' | 'person' | 'date' | 'record' | 'list'

export interface FieldOption {
  value: string
  label: string
}

export interface ColumnGuide {
  label: string
  values: Record<string, string>
}

export interface ListColumn {
  key: string
  label: string
  kind: 'text' | 'email' | 'select'
  options?: FieldOption[]
  required?: boolean
  guide?: ColumnGuide
}

export interface FieldList {
  columns: ListColumn[]
  itemLabel?: string
  min?: number
  max?: number
}

export interface FieldCondition {
  field: string
  values: string[]
}

export interface RecordSource {
  url: string
  tokenEnv?: string
  idField?: string
  fill?: Record<string, string>
}

export interface FieldDefinition {
  key: string
  label: string
  kind: FieldKind
  options?: FieldOption[]
  required?: boolean
  groupable?: boolean
  wakesAgent?: boolean
  source?: RecordSource
  types?: string[]
  when?: FieldCondition
  list?: FieldList
}

export interface RequestType {
  key: string
  label: string
  color: string
  ownerId?: string
  fixedTitle?: string
  note?: string
  hideDescription?: boolean
}

export interface BoardSlackApp {
  botTokenEnv: string
  relaySecretEnv?: string
  appTokenEnv?: string
}

export interface BoardInputs {
  slackChannelId?: string
  slackApp?: BoardSlackApp
  slackDirectMessages?: boolean
  slackDirectMessagesInChannel?: boolean
  slackThreadReplies?: boolean
  slackBotUserIds?: string[]
  form?: boolean
}

export interface BoardAgent {
  enabled: boolean
  name: string
  endpoint: string
  model?: string
  tokenEnv?: string
  secretEnv?: string
  slackUsername?: string
  slackIconUrl?: string
  replyMode?: AgentReplyMode
  triage?: AgentTriage
  quietPeople?: string[]
  replyRules?: AgentReplyRules
}

export interface AgentReplyRules {
  linkOrigins?: string[]
  blockedPhrases?: string[]
}

export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

export type WriteMethod = (typeof WRITE_METHODS)[number]

export interface ForbiddenWrite {
  method: WriteMethod
  path: string
  reason: string
}

export interface BoardWrites {
  enabled: boolean
  name: string
  baseUrl: string
  pathPrefix: string
  keyEnv: string
  keyHeader: string
  actorEmailHeader: string
  forbidden?: ForbiddenWrite[]
}

export type TriageClassifierKind = 'decisions' | 'chat'

export interface TriageClassifier {
  kind: TriageClassifierKind
  model: string
}

export interface TriageQuestion {
  name: string
  instructions: string
}

export interface AgentTriage {
  enabled: boolean
  classifiers: TriageClassifier[]
  questions: TriageQuestion[]
  intakeQuestions?: TriageQuestion[]
  threshold?: number
}

export type AgentReplyMode = 'tool' | 'output'

export interface BoardRules {
  nudgeAtHour?: number
  nudgeAfterDays?: number
  notifyOwnerOnReply?: boolean
  notifyOwnerOnAssign?: boolean
  notifyRequester?: boolean
  handoffDigestAtHour?: number
  autoCloseAfterBusinessDays?: number
  reopenOnReply?: boolean
  stillNeededAfterDays?: number
  autoCloseNoteInThread?: boolean
  closeNoticeInThread?: boolean
  approvalsInThread?: boolean
  slackNotices?: boolean
  timeZone?: string
  workHours?: { start: number; end: number }
  escalateAfterDays?: number
  operators?: string[]
  escalation?: BoardEscalation
  reminders?: BoardReminder[]
}

export interface BoardReminder {
  key: string
  name: string
  field: string
  days: number
  atHour?: number
  stages?: Stage[]
  instructions: string
}

export interface BoardEscalation {
  slackMention: string
  afterBusinessDays?: number
}

export interface BoardIntake {
  key: string
  name: string
  tokenEnv?: string
  path?: string
  reference?: string
  title: string
  note?: string
  type?: string
  required?: string[]
  fields?: Record<string, string>
  labels?: Record<string, string>
}

export interface RotationMember {
  personId: string
  awayUntil?: string
}

export interface BoardAccess {
  members: string[]
}

export interface BoardSettings {
  access?: BoardAccess
  inputs: BoardInputs
  types: RequestType[]
  stages?: StageLabel[]
  resolutionLabels?: Partial<Record<Resolution, string>>
  fields: FieldDefinition[]
  defaultGroupBy?: string
  agent?: BoardAgent
  writes?: BoardWrites
  intakes?: BoardIntake[]
  rotation: RotationMember[]
  rules: BoardRules
}

export interface Board {
  id: string
  name: string
  prefix: string
  description: string
  settings: BoardSettings
  createdAt: string
}

export interface Attachment {
  name: string
  url: string
  mimetype?: string
  size?: number
}

export interface UnreadableFile {
  name: string
  mimetype?: string
  size?: number
  reason: string
}

export interface SlackThread {
  channel: string
  threadTs: string
  source: 'channel' | 'dm' | 'board'
}

export interface Request {
  id: string
  boardId: string
  number: number
  title: string
  summary: string
  description: string
  stage: Stage
  resolution?: Resolution
  type?: string
  priority: Priority
  fields: Record<string, string>
  requesterId: string
  ownerId?: string
  slack?: SlackThread
  attachments?: Attachment[]
  stageSince: string
  lastVoice?: Voice
  lastVoiceAt?: string
  createdAt: string
  updatedAt: string
  closedAt?: string
  movedFrom?: string
}

export type Voice = 'requester' | 'team' | 'agent'

export type ActivityKind =
  | 'message'
  | 'internal_note'
  | 'stage_changed'
  | 'owner_changed'
  | 'fields_changed'
  | 'moved'
  | 'handoff'
  | 'pull_request'
  | 'agent_work'
  | 'created'
  | 'approval_requested'
  | 'approval_decided'
  | 'writes_proposed'
  | 'writes_settled'

export interface Activity {
  id: number
  requestId: string
  kind: ActivityKind
  at: string
  actorId?: string
  voice?: Voice
  origin?: 'slack' | 'board' | 'agent' | 'api' | 'import' | 'system'
  slackTs?: string
  data: Record<string, unknown>
}

export interface Person {
  id: string
  slackUserId?: string
  name: string
  email?: string
  avatarUrl?: string
  slackUserToken?: string
  createdAt: string
}

export type RequestEventName =
  | 'request.created'
  | 'request.assigned'
  | 'request.commented'
  | 'request.status_changed'
  | 'request.handed_off'
  | 'request.closed'
  | 'request.approval_decided'
  | 'request.writes_settled'
  | 'request.reminder_due'
  | 'request.field_changed'

export interface RequestEvent {
  name: RequestEventName
  request: Request
  activity?: Activity
  actorId?: string
}
