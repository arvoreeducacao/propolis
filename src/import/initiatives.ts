import { z } from 'zod'
import {
  addStream,
  createInitiative,
  createMilestone,
  createTask,
  getInitiative,
  INITIATIVE_STATUSES,
  insertTaskEvent,
  linkRequest,
  listMilestones,
  listStreams,
  listTaskEvents,
  listTasks,
  MILESTONE_STATUSES,
  TASK_STATUSES,
} from '../domain/initiatives.js'
import { findPersonByEmail, upsertEmailPerson } from '../domain/people.js'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const email = z.string().regex(/^[^@\s]+@[^@\s]+$/)
const text = z.string().nullish()
const link = z.object({ url: z.string().min(1), title: z.string().default('') })

const eventKinds = [
  'created',
  'changed',
  'edited',
  'comment',
  'pull_request',
  'link_added',
  'request_linked',
  'request_unlinked',
  'checked',
] as const

const fileSchema = z.object({
  schemaVersion: z.literal(1),
  people: z.array(z.object({ email, name: z.string().min(1) })).default([]),
  initiatives: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      description: z.string().default(''),
      startsOn: date,
      endsOn: date,
      status: z.enum(INITIATIVE_STATUSES).default('active'),
      createdBy: email.nullish(),
      createdAt: z.string().nullish(),
      links: z.array(link).default([]),
      streams: z
        .array(
          z.object({
            key: z.string().min(1),
            name: z.string().min(1),
            goal: z.string().default(''),
            color: z.string().nullish(),
            waitingOn: text,
            atRisk: z.boolean().default(false),
          }),
        )
        .default([]),
      tasks: z
        .array(
          z.object({
            number: z.number().int().positive(),
            stream: z.string().nullish(),
            title: z.string().min(1),
            description: z.string().default(''),
            status: z.enum(TASK_STATUSES),
            owner: email.nullish(),
            week: date.nullish(),
            position: z.number().int().default(0),
            size: text,
            blockedReason: text,
            dependsOn: z.string().default(''),
            cautions: z.string().default(''),
            stretch: z.boolean().default(false),
            pullRequestUrl: text,
            checklist: z.array(z.object({ text: z.string().min(1), done: z.boolean() })).default([]),
            links: z.array(link).default([]),
            requests: z.array(z.string().min(1)).default([]),
            createdAt: z.string().nullish(),
            updatedAt: z.string().nullish(),
            events: z
              .array(
                z.object({
                  kind: z.enum(eventKinds),
                  at: z.string().min(1),
                  actor: email.nullish(),
                  data: z.record(z.string(), z.unknown()).default({}),
                }),
              )
              .default([]),
          }),
        )
        .default([]),
    }),
  ),
  milestones: z
    .array(
      z.object({
        initiative: z.string().nullish(),
        title: z.string().min(1),
        goal: z.string().default(''),
        dueOn: date,
        owner: email.nullish(),
        status: z.enum(MILESTONE_STATUSES).default('planned'),
        notes: z.string().default(''),
        url: text,
      }),
    )
    .default([]),
})

export type InitiativesFile = z.infer<typeof fileSchema>

export function parseInitiativesFile(value: unknown): InitiativesFile {
  return fileSchema.parse(value)
}

export interface InitiativesImportReport {
  initiatives: { imported: number; skipped: number }
  streams: number
  tasks: number
  events: number
  requestLinks: number
  milestones: { imported: number; skipped: number }
  people: { matched: number; created: number }
  mismatches: string[]
  verified: boolean
}

export function importInitiatives(file: InitiativesFile): InitiativesImportReport {
  const report: InitiativesImportReport = {
    initiatives: { imported: 0, skipped: 0 },
    streams: 0,
    tasks: 0,
    events: 0,
    requestLinks: 0,
    milestones: { imported: 0, skipped: 0 },
    people: { matched: 0, created: 0 },
    mismatches: [],
    verified: false,
  }
  const names = new Map(file.people.map((entry) => [entry.email.toLowerCase(), entry.name]))
  const resolved = new Map<string, string>()
  const personId = (address: string | null | undefined): string | undefined => {
    if (!address) return undefined
    const key = address.toLowerCase()
    const cached = resolved.get(key)
    if (cached) return cached
    const existing = findPersonByEmail(key)
    if (existing) report.people.matched += 1
    else report.people.created += 1
    const id = (
      existing ?? upsertEmailPerson({ email: key, name: names.get(key) ?? (key.split('@')[0] as string) })
    ).id
    resolved.set(key, id)
    return id
  }

  for (const entry of file.initiatives) {
    if (getInitiative(entry.id)) {
      report.initiatives.skipped += 1
      continue
    }
    const initiative = createInitiative({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      startsOn: entry.startsOn,
      endsOn: entry.endsOn,
      status: entry.status,
      links: entry.links,
      createdBy: personId(entry.createdBy),
      now: entry.createdAt ?? undefined,
    })
    report.initiatives.imported += 1
    const streams = new Map<string, string>()
    for (const [position, stream] of entry.streams.entries()) {
      const created = addStream(initiative.id, {
        name: stream.name,
        goal: stream.goal,
        color: stream.color ?? undefined,
        waitingOn: stream.waitingOn ?? undefined,
        atRisk: stream.atRisk,
        position,
      })
      streams.set(stream.key, created.id)
      report.streams += 1
    }
    for (const task of entry.tasks) {
      const created = createTask(
        {
          initiativeId: initiative.id,
          number: task.number,
          streamId: task.stream ? streams.get(task.stream) : undefined,
          title: task.title,
          description: task.description,
          status: task.status,
          ownerId: personId(task.owner),
          week: task.week ?? undefined,
          position: task.position,
          size: task.size ?? undefined,
          blockedReason: task.blockedReason ?? undefined,
          dependsOn: task.dependsOn,
          cautions: task.cautions,
          stretch: task.stretch,
          pullRequestUrl: task.pullRequestUrl ?? undefined,
          checklist: task.checklist,
          links: task.links,
          createdAt: task.createdAt ?? undefined,
          updatedAt: task.updatedAt ?? undefined,
        },
        { origin: 'import' },
      )
      report.tasks += 1
      for (const event of task.events) {
        insertTaskEvent({
          taskId: created.id,
          kind: event.kind,
          at: event.at,
          actorId: personId(event.actor),
          origin: 'import',
          data: event.data,
        })
        report.events += 1
      }
      for (const requestId of task.requests) {
        linkRequest(created.id, requestId, { origin: 'import' }, task.createdAt ?? undefined)
        report.requestLinks += 1
      }
    }
  }

  for (const milestone of file.milestones) {
    const initiativeId = milestone.initiative ?? undefined
    const duplicate = listMilestones({}).some(
      (existing) =>
        existing.title === milestone.title &&
        existing.dueOn === milestone.dueOn &&
        (existing.initiativeId ?? null) === (initiativeId ?? null),
    )
    if (duplicate) {
      report.milestones.skipped += 1
      continue
    }
    createMilestone({
      initiativeId,
      title: milestone.title,
      goal: milestone.goal,
      dueOn: milestone.dueOn,
      ownerId: personId(milestone.owner),
      status: milestone.status,
      notes: milestone.notes,
      url: milestone.url ?? undefined,
    })
    report.milestones.imported += 1
  }

  for (const entry of file.initiatives) {
    if (!getInitiative(entry.id)) {
      report.mismatches.push(`initiative ${entry.id} is missing`)
      continue
    }
    const streams = listStreams(entry.id).length
    if (streams !== entry.streams.length)
      report.mismatches.push(`initiative ${entry.id}: ${streams} streams, file has ${entry.streams.length}`)
    const tasks = listTasks({ initiativeId: entry.id })
    if (tasks.length !== entry.tasks.length)
      report.mismatches.push(`initiative ${entry.id}: ${tasks.length} tasks, file has ${entry.tasks.length}`)
    for (const task of entry.tasks) {
      const stored = tasks.find((candidate) => candidate.number === task.number)
      if (!stored) {
        report.mismatches.push(`initiative ${entry.id}: T-${task.number} is missing`)
        continue
      }
      if (stored.title !== task.title || stored.status !== task.status)
        report.mismatches.push(`initiative ${entry.id}: T-${task.number} differs`)
      const events = listTaskEvents(stored.id).length
      if (events < task.events.length)
        report.mismatches.push(
          `initiative ${entry.id}: T-${task.number} has ${events} events, file has ${task.events.length}`,
        )
    }
  }
  const milestones = listMilestones({})
  for (const milestone of file.milestones) {
    if (
      !milestones.some((existing) => existing.title === milestone.title && existing.dueOn === milestone.dueOn)
    )
      report.mismatches.push(`milestone ${milestone.title} is missing`)
  }
  report.verified = report.mismatches.length === 0
  return report
}
