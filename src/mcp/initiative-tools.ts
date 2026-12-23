import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { taskEventsFor, taskFor } from '../domain/access.js'
import type { ApiToken } from '../domain/api-tokens.js'
import {
  addChecklistItem,
  addStream,
  addTaskLink,
  commentTask,
  createInitiative,
  createMilestone,
  createTask,
  getMilestone,
  getStream,
  getTask,
  INITIATIVE_STATUSES,
  type Initiative,
  InitiativeError,
  type InitiativeTask,
  linkRequest,
  listInitiatives,
  listMilestones,
  listStreams,
  listTaskEvents,
  listTasks,
  MILESTONE_STATUSES,
  type Milestone,
  resolveInitiative,
  resolveStream,
  setChecklistItem,
  TASK_STATUSES,
  updateInitiative,
  updateMilestone,
  updateTask,
} from '../domain/initiatives.js'
import {
  findPersonByEmail,
  getPerson,
  listPeople,
  personIdForSlackUser,
  upsertEmailPerson,
} from '../domain/people.js'
import { getRequest } from '../domain/requests.js'
import { onlyReads } from './only-reads.js'
import { type Actor, canAccessBoard, ToolError } from './tools.js'

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

function run(operation: () => unknown): ToolResult {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(operation(), null, 2) }] }
  } catch (error) {
    if (error instanceof ToolError || error instanceof InitiativeError)
      return { content: [{ type: 'text', text: error.message }], isError: true }
    console.error('mcp tool failed', error)
    return { content: [{ type: 'text', text: 'internal error' }], isError: true }
  }
}

function requireInitiative(reference: string): Initiative {
  const initiative = resolveInitiative(reference)
  if (!initiative) {
    const known = listInitiatives({ status: 'active' })
      .map((candidate) => candidate.id)
      .join(', ')
    throw new ToolError(`unknown initiative: ${reference}. Active: ${known || 'none'}`)
  }
  return initiative
}

function requireTask(initiativeReference: string, taskReference: string | number): InitiativeTask {
  const initiative = requireInitiative(initiativeReference)
  const task = getTask(initiative.id, taskReference)
  if (!task) throw new ToolError(`task not found: ${taskReference} in ${initiative.id}`)
  return task
}

function personRef(reference: string, actor: Actor | undefined): string {
  const value = reference.trim()
  if (value.toLowerCase() === 'me') {
    if (!actor) throw new ToolError('"me" needs the actor email header')
    return actor.personId
  }
  if (value.includes('@')) {
    const email = value.toLowerCase()
    return (findPersonByEmail(email) ?? upsertEmailPerson({ email, name: email.split('@')[0] as string })).id
  }
  if (/^[UW][A-Z0-9]{6,}$/.test(value)) return personIdForSlackUser(value)
  if (getPerson(value)) return value
  const lowered = value.toLowerCase()
  const byName = listPeople().filter((person) => person.name.toLowerCase() === lowered)
  if (byName.length === 1) return (byName[0] as { id: string }).id
  throw new ToolError(`unknown person: ${reference}. Use an email, a Slack user id or "me".`)
}

function person(id: string | undefined) {
  if (!id) return null
  const found = getPerson(id)
  return found ? { id: found.id, name: found.name, email: found.email } : { id }
}

function streamRef(initiativeId: string, reference: string): string {
  const stream = resolveStream(initiativeId, reference)
  if (!stream) {
    const known = listStreams(initiativeId)
      .map((candidate) => candidate.name)
      .join(', ')
    throw new ToolError(`unknown stream: ${reference}. Streams: ${known || 'none'}`)
  }
  return stream.id
}

const readsWith = (token: ApiToken) => (requestId: string) => {
  const request = getRequest(requestId)
  return !request || canAccessBoard(token, request.boardId)
}

function taskSummary(token: ApiToken, task: InitiativeTask) {
  return {
    initiative: task.initiativeId,
    task: task.ref,
    title: task.title,
    status: task.status,
    owner: person(task.ownerId),
    week: task.week ?? null,
    stream: task.streamId ? (getStream(task.streamId)?.name ?? null) : null,
    size: task.size ?? null,
    blockedReason: task.blockedReason ?? null,
    pullRequest: task.pullRequestUrl ?? null,
    requests: taskFor(task, readsWith(token)).requestIds,
    updatedAt: task.updatedAt,
  }
}

function taskDetail(token: ApiToken, task: InitiativeTask) {
  return {
    ...taskSummary(token, task),
    description: task.description,
    dependsOn: task.dependsOn,
    cautions: task.cautions,
    stretch: task.stretch,
    checklist: task.checklist.map((item, index) => ({ item: index + 1, ...item })),
    links: task.links,
    requests: taskFor(task, readsWith(token)).requestIds.map((id) => {
      const request = getRequest(id)
      return request ? { id, title: request.title, stage: request.stage } : { id, missing: true }
    }),
    history: taskEventsFor(listTaskEvents(task.id), readsWith(token)).map((event) => ({
      kind: event.kind,
      at: event.at,
      by: person(event.actorId)?.name ?? event.origin ?? null,
      ...event.data,
    })),
  }
}

function milestoneSummary(milestone: Milestone) {
  return {
    milestone: milestone.id,
    initiative: milestone.initiativeId ?? null,
    title: milestone.title,
    goal: milestone.goal,
    dueOn: milestone.dueOn,
    owner: person(milestone.ownerId),
    status: milestone.status,
    notes: milestone.notes,
    url: milestone.url ?? null,
  }
}

function initiativeSummary(initiative: Initiative) {
  const tasks = listTasks({ initiativeId: initiative.id })
  return {
    initiative: initiative.id,
    name: initiative.name,
    status: initiative.status,
    startsOn: initiative.startsOn,
    endsOn: initiative.endsOn,
    tasks: tasks.length,
    open: tasks.filter((task) => task.status !== 'done').length,
  }
}

const initiativeArg = z.string().describe('Initiative id (slug) or exact name')
const taskArg = z
  .union([z.string(), z.number()])
  .describe('Task number in the initiative, for example T-8 or 8')
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const personArg = z.string().describe('Email, Slack user id, person id or "me"')

export function registerInitiativeTools(server: McpServer, token: ApiToken, actor: Actor | undefined): void {
  const by = { actorId: actor?.personId, origin: 'agent' as const }

  server.registerTool(
    'list_initiatives',
    {
      ...onlyReads(token),
      description: 'List initiatives with their dates and how many tasks are open. Active ones by default.',
      inputSchema: {
        status: z
          .enum([...INITIATIVE_STATUSES, 'all'])
          .optional()
          .describe('Default active'),
      },
    },
    (input) =>
      run(() => {
        const status = input.status ?? 'active'
        const initiatives = status === 'all' ? listInitiatives() : listInitiatives({ status })
        return { initiatives: initiatives.map(initiativeSummary) }
      }),
  )

  server.registerTool(
    'get_initiative',
    {
      ...onlyReads(token),
      description:
        'Read an initiative: its notes and links, its streams, its milestones and every task with owner, week and status.',
      inputSchema: { initiative: initiativeArg },
    },
    (input) =>
      run(() => {
        const initiative = requireInitiative(input.initiative)
        return {
          ...initiativeSummary(initiative),
          description: initiative.description,
          links: initiative.links,
          streams: listStreams(initiative.id).map((stream) => ({
            name: stream.name,
            goal: stream.goal,
            waitingOn: stream.waitingOn ?? null,
            atRisk: stream.atRisk,
          })),
          milestones: listMilestones({ initiativeId: initiative.id }).map(milestoneSummary),
          taskList: listTasks({ initiativeId: initiative.id }).map((task) => taskSummary(token, task)),
        }
      }),
  )

  server.registerTool(
    'create_initiative',
    {
      description: 'Start an initiative with a period and, optionally, its streams of work.',
      inputSchema: {
        name: z.string().min(1).max(120),
        starts_on: date.describe('First day, YYYY-MM-DD'),
        ends_on: date.describe('Last day, YYYY-MM-DD'),
        id: z.string().max(60).optional().describe('Slug; derived from the name when missing'),
        description: z.string().max(100_000).optional().describe('Goal and notes, plain text or Markdown'),
        streams: z.array(z.string().min(1).max(80)).max(20).optional().describe('Stream names'),
      },
    },
    (input) =>
      run(() => {
        const initiative = createInitiative({
          id: input.id,
          name: input.name,
          description: input.description,
          startsOn: input.starts_on,
          endsOn: input.ends_on,
          createdBy: actor?.personId,
        })
        for (const name of input.streams ?? []) addStream(initiative.id, { name })
        return initiativeSummary(initiative)
      }),
  )

  server.registerTool(
    'update_initiative',
    {
      description:
        'Change the name, notes, dates or status of an initiative. Status archived hides it from the list.',
      inputSchema: {
        initiative: initiativeArg,
        name: z.string().min(1).max(120).optional(),
        description: z.string().max(100_000).optional(),
        starts_on: date.optional(),
        ends_on: date.optional(),
        status: z.enum(INITIATIVE_STATUSES).optional(),
        add_stream: z.string().min(1).max(80).optional().describe('Name of a new stream to add'),
      },
    },
    (input) =>
      run(() => {
        const initiative = requireInitiative(input.initiative)
        const updated = updateInitiative(initiative.id, {
          name: input.name,
          description: input.description,
          startsOn: input.starts_on,
          endsOn: input.ends_on,
          status: input.status,
        })
        if (input.add_stream) addStream(initiative.id, { name: input.add_stream })
        return initiativeSummary(updated)
      }),
  )

  server.registerTool(
    'list_tasks',
    {
      ...onlyReads(token),
      description:
        'List initiative tasks. Filter by initiative, owner, status, week or open. Use owner "me" for the person in the actor header.',
      inputSchema: {
        initiative: initiativeArg.optional(),
        owner: personArg.optional(),
        status: z.enum(TASK_STATUSES).optional(),
        week: date.optional().describe('Any day of the week'),
        open: z.boolean().optional().describe('True for tasks not done'),
        limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
      },
    },
    (input) =>
      run(() => {
        const tasks = listTasks({
          initiativeId: input.initiative ? requireInitiative(input.initiative).id : undefined,
          ownerId: input.owner ? personRef(input.owner, actor) : undefined,
          status: input.status,
          week: input.week,
          open: input.open,
        })
        return {
          tasks: tasks.slice(0, input.limit ?? 50).map((task) => taskSummary(token, task)),
          total: tasks.length,
        }
      }),
  )

  server.registerTool(
    'get_task',
    {
      ...onlyReads(token),
      description:
        'Read one initiative task with description, dependencies, cautions, checklist, links, linked requests and history.',
      inputSchema: { initiative: initiativeArg, task: taskArg },
    },
    (input) => run(() => taskDetail(token, requireTask(input.initiative, input.task))),
  )

  server.registerTool(
    'create_task',
    {
      description: 'Add a task to an initiative. Week is any day of the week it belongs to.',
      inputSchema: {
        initiative: initiativeArg,
        title: z.string().min(1).max(300),
        description: z.string().max(50_000).optional(),
        stream: z.string().optional().describe('Stream name'),
        owner: personArg.optional(),
        week: date.optional(),
        status: z.enum(TASK_STATUSES).optional().describe('Default todo'),
        size: z.string().max(40).optional().describe('Free text, for example "1 week"'),
      },
    },
    (input) =>
      run(() => {
        const initiative = requireInitiative(input.initiative)
        const task = createTask(
          {
            initiativeId: initiative.id,
            title: input.title,
            description: input.description,
            streamId: input.stream ? streamRef(initiative.id, input.stream) : undefined,
            ownerId: input.owner ? personRef(input.owner, actor) : undefined,
            week: input.week,
            status: input.status,
            size: input.size,
          },
          by,
        )
        return taskSummary(token, task)
      }),
  )

  server.registerTool(
    'update_task',
    {
      description:
        'Change a task: title, description, status, owner, week, stream, size, what blocks it or what it depends on. Send owner "none" to free it.',
      inputSchema: {
        initiative: initiativeArg,
        task: taskArg,
        title: z.string().min(1).max(300).optional(),
        description: z.string().max(50_000).optional(),
        status: z.enum(TASK_STATUSES).optional(),
        owner: personArg.optional(),
        week: date.optional(),
        stream: z.string().optional(),
        size: z.string().max(40).optional(),
        blocked_reason: z.string().max(2000).optional(),
        depends_on: z.string().max(5000).optional(),
      },
    },
    (input) =>
      run(() => {
        const task = requireTask(input.initiative, input.task)
        const owner =
          input.owner === undefined
            ? undefined
            : input.owner.toLowerCase() === 'none'
              ? null
              : personRef(input.owner, actor)
        const updated = updateTask(
          task.id,
          {
            title: input.title,
            description: input.description,
            status: input.status,
            ownerId: owner,
            week: input.week,
            streamId: input.stream ? streamRef(task.initiativeId, input.stream) : undefined,
            size: input.size,
            blockedReason: input.blocked_reason,
            dependsOn: input.depends_on,
          },
          by,
        )
        return taskSummary(token, updated)
      }),
  )

  server.registerTool(
    'pick_task',
    {
      description:
        'Take a task for the person in the actor header and move it to doing. Refuses a task owned by someone else.',
      inputSchema: { initiative: initiativeArg, task: taskArg },
    },
    (input) =>
      run(() => {
        if (!actor) throw new ToolError('pick_task needs the actor email header')
        const task = requireTask(input.initiative, input.task)
        if (task.ownerId && task.ownerId !== actor.personId)
          throw new ToolError(`${task.ref} is owned by ${person(task.ownerId)?.name ?? task.ownerId}`)
        const updated = updateTask(
          task.id,
          { ownerId: actor.personId, status: task.status === 'done' ? 'done' : 'doing' },
          by,
        )
        return taskSummary(token, updated)
      }),
  )

  server.registerTool(
    'comment_task',
    {
      description: 'Write a comment in the history of a task.',
      inputSchema: { initiative: initiativeArg, task: taskArg, text: z.string().min(1).max(10_000) },
    },
    (input) =>
      run(() => {
        const task = requireTask(input.initiative, input.task)
        commentTask(task.id, input.text, by)
        return taskSummary(token, task)
      }),
  )

  server.registerTool(
    'link_task',
    {
      description:
        'Attach something to a task: a GitHub pull request URL becomes its pull request, a request id (for example REQ-12) links that request, any other URL becomes a link.',
      inputSchema: {
        initiative: initiativeArg,
        task: taskArg,
        url: z.string().max(2000).optional(),
        title: z.string().max(300).optional().describe('Label for a plain link'),
        request: z.string().max(60).optional().describe('Request id on a board'),
      },
    },
    (input) =>
      run(() => {
        if (!input.url && !input.request) throw new ToolError('send url or request')
        let task = requireTask(input.initiative, input.task)
        if (input.request) {
          const request = getRequest(input.request.toUpperCase()) ?? getRequest(input.request)
          if (!request || !canAccessBoard(token, request.boardId)) {
            throw new ToolError(`request not found: ${input.request}`)
          }
          task = linkRequest(task.id, request.id, by)
        }
        if (input.url) {
          task = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(input.url)
            ? updateTask(task.id, { pullRequestUrl: input.url }, by)
            : addTaskLink(task.id, { url: input.url, title: input.title ?? '' }, by)
        }
        return taskDetail(token, task)
      }),
  )

  server.registerTool(
    'check_task',
    {
      description:
        'Tick or untick a checklist item of a task, by its number or its text. A text that is not on the list is added.',
      inputSchema: {
        initiative: initiativeArg,
        task: taskArg,
        item: z.union([z.string(), z.number()]).describe('Item number (from 1) or its text'),
        done: z.boolean().optional().describe('Default true'),
      },
    },
    (input) =>
      run(() => {
        let task = requireTask(input.initiative, input.task)
        const done = input.done ?? true
        const asNumber = typeof input.item === 'number' ? input.item : Number(input.item)
        let index =
          Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= task.checklist.length ? asNumber - 1 : -1
        if (index < 0) {
          const text = String(input.item).trim().toLowerCase()
          index = task.checklist.findIndex((entry) => entry.text.toLowerCase() === text)
        }
        if (index < 0) {
          task = addChecklistItem(task.id, String(input.item), by)
          index = task.checklist.length - 1
        }
        return taskDetail(token, setChecklistItem(task.id, index, done, by))
      }),
  )

  server.registerTool(
    'list_milestones',
    {
      ...onlyReads(token),
      description:
        'List milestones by date. With initiative, returns its own milestones and the ones shared by every initiative.',
      inputSchema: {
        initiative: initiativeArg.optional(),
        from: date.optional(),
        to: date.optional(),
      },
    },
    (input) =>
      run(() => ({
        milestones: listMilestones({
          initiativeId: input.initiative ? requireInitiative(input.initiative).id : undefined,
          from: input.from,
          to: input.to,
        }).map(milestoneSummary),
      })),
  )

  server.registerTool(
    'create_milestone',
    {
      description: 'Create a milestone with a due date. Without initiative it is shared by every initiative.',
      inputSchema: {
        title: z.string().min(1).max(200),
        due_on: date,
        initiative: initiativeArg.optional(),
        goal: z.string().max(5000).optional().describe('What is shown or delivered'),
        owner: personArg.optional(),
        notes: z.string().max(20_000).optional(),
      },
    },
    (input) =>
      run(() =>
        milestoneSummary(
          createMilestone({
            title: input.title,
            dueOn: input.due_on,
            initiativeId: input.initiative ? requireInitiative(input.initiative).id : undefined,
            goal: input.goal,
            ownerId: input.owner ? personRef(input.owner, actor) : undefined,
            notes: input.notes,
          }),
        ),
      ),
  )

  server.registerTool(
    'update_milestone',
    {
      description: 'Change a milestone: status, title, goal, due date, owner, notes or link.',
      inputSchema: {
        milestone: z.string().describe('Milestone id from list_milestones'),
        status: z.enum(MILESTONE_STATUSES).optional(),
        title: z.string().min(1).max(200).optional(),
        goal: z.string().max(5000).optional(),
        due_on: date.optional(),
        owner: personArg.optional(),
        notes: z.string().max(20_000).optional(),
        url: z.string().max(2000).optional(),
      },
    },
    (input) =>
      run(() => {
        if (!getMilestone(input.milestone)) throw new ToolError(`milestone not found: ${input.milestone}`)
        return milestoneSummary(
          updateMilestone(input.milestone, {
            status: input.status,
            title: input.title,
            goal: input.goal,
            dueOn: input.due_on,
            ownerId: input.owner ? personRef(input.owner, actor) : undefined,
            notes: input.notes,
            url: input.url,
          }),
        )
      }),
  )
}
