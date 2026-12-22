import { z } from 'zod'
import { agentEndpointIssue } from '../agents/endpoint-guard.js'
import { MAX_LIST_ITEMS } from '../domain/field-rules.js'
import { RESOLUTIONS, STAGES, WRITE_METHODS } from '../domain/types.js'
import { isSecretEnvName, SECRET_ENV_PREFIXES, type SecretEnvKind } from '../secret-env.js'
import { headerNameIssue, writesTargetIssue } from '../writes/calls.js'

const envName = (kind: SecretEnvKind) =>
  z.string().refine((name) => isSecretEnvName(kind, name), {
    message: `must be an environment variable name that starts with ${SECRET_ENV_PREFIXES[kind]}`,
  })
const slug = z.string().regex(/^[a-z][a-z0-9_]*$/)

const recordSource = z.object({
  url: z.string().max(500),
  tokenEnv: envName('records').optional(),
  idField: slug.optional(),
  fill: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/), slug).optional(),
})

const stageLabel = z.object({ key: z.enum(STAGES), label: z.string().trim().min(1).max(40) })

const fieldOptions = z
  .array(z.object({ value: z.string().min(1).max(80), label: z.string().min(1).max(80) }))
  .max(100)

const listItems = z.number().int().min(1).max(MAX_LIST_ITEMS)

const fieldList = z
  .object({
    columns: z
      .array(
        z.object({
          key: slug,
          label: z.string().min(1).max(80),
          kind: z.enum(['text', 'email', 'select']),
          options: fieldOptions.optional(),
          required: z.boolean().optional(),
          guide: z
            .object({
              label: z.string().trim().min(1).max(80),
              values: z.record(z.string(), z.string().max(120)),
            })
            .optional(),
        }),
      )
      .min(1)
      .max(8),
    itemLabel: z.string().trim().min(1).max(40).optional(),
    min: listItems.optional(),
    max: listItems.optional(),
  })
  .superRefine((list, ctx) => {
    if ((list.min ?? 1) > (list.max ?? MAX_LIST_ITEMS)) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'must not be larger than max' })
    }
    const keys = new Set<string>()
    for (const [index, column] of list.columns.entries()) {
      if (keys.has(column.key)) {
        ctx.addIssue({ code: 'custom', path: ['columns', index, 'key'], message: 'duplicate column key' })
      }
      keys.add(column.key)
      if (column.kind === 'select' && !column.options?.length) {
        ctx.addIssue({ code: 'custom', path: ['columns', index, 'options'], message: 'select needs options' })
      }
      const guided = Object.keys(column.guide?.values ?? {})
      const known = column.kind === 'select' ? (column.options ?? []) : []
      if (column.guide && !guided.every((value) => known.some((option) => option.value === value))) {
        ctx.addIssue({ code: 'custom', path: ['columns', index, 'guide'], message: 'unknown option' })
      }
    }
  })

const fieldDefinition = z.object({
  key: slug,
  label: z.string().min(1).max(80),
  kind: z.enum(['select', 'text', 'file', 'person', 'date', 'record', 'list']),
  options: fieldOptions.optional(),
  required: z.boolean().optional(),
  groupable: z.boolean().optional(),
  wakesAgent: z.boolean().optional(),
  source: recordSource.optional(),
  types: z.array(slug).max(30).optional(),
  when: z.object({ field: slug, values: z.array(z.string().min(1).max(80)).min(1).max(100) }).optional(),
  list: fieldList.optional(),
})

const requestType = z.object({
  key: slug,
  label: z.string().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  ownerId: z.string().min(1).max(120).optional(),
  fixedTitle: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().min(1).max(300).optional(),
  hideDescription: z.boolean().optional(),
})

const triageQuestion = z.object({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
  instructions: z.string().trim().min(1).max(2000),
})

const agent = z.object({
  enabled: z.boolean(),
  name: z.string().max(80),
  endpoint: z.string().max(500),
  model: z.string().trim().min(1).max(120).optional(),
  tokenEnv: envName('agent').optional(),
  secretEnv: envName('agent').optional(),
  slackUsername: z.string().max(80).optional(),
  slackIconUrl: z.string().url().max(500).optional(),
  replyMode: z.enum(['tool', 'output']).optional(),
  triage: z
    .object({
      enabled: z.boolean(),
      classifiers: z
        .array(z.object({ kind: z.enum(['decisions', 'chat']), model: z.string().trim().min(1).max(120) }))
        .min(1)
        .max(5),
      questions: z.array(triageQuestion).max(10),
      intakeQuestions: z.array(triageQuestion).max(10).optional(),
      threshold: z.number().min(0.5).max(1).optional(),
    })
    .refine((triage) => triage.questions.length > 0 || (triage.intakeQuestions?.length ?? 0) > 0, {
      message: 'needs at least one question or intake question',
      path: ['questions'],
    })
    .optional(),
  quietPeople: z.array(z.string().min(1).max(120)).max(20).optional(),
  replyRules: z
    .object({
      linkOrigins: z
        .array(
          z
            .string()
            .max(200)
            .refine((value) => URL.canParse(value) && new URL(value).origin === value, {
              message: 'must be an origin such as https://example.com',
            }),
        )
        .max(20)
        .optional(),
      blockedPhrases: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
    })
    .optional(),
})

const headerName = z.string().superRefine((name, ctx) => {
  const issue = headerNameIssue(name)
  if (issue) ctx.addIssue({ code: 'custom', message: issue })
})

const writes = z.object({
  enabled: z.boolean(),
  name: z.string().trim().min(1).max(40),
  baseUrl: z.string().max(500),
  pathPrefix: z.string().regex(/^\/[A-Za-z0-9_\-/.]*\/$/),
  keyEnv: envName('writes'),
  keyHeader: headerName,
  actorEmailHeader: headerName,
  forbidden: z
    .array(
      z.object({
        method: z.enum(WRITE_METHODS),
        path: z
          .string()
          .max(300)
          .regex(/^\/[A-Za-z0-9_\-/.:]+$/),
        reason: z.string().trim().min(1).max(300),
      }),
    )
    .max(30)
    .optional(),
})

const bodyKey = z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/)

const intake = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  name: z.string().min(1).max(80),
  tokenEnv: envName('intake').optional(),
  path: z
    .string()
    .regex(/^\/[A-Za-z0-9/_-]{1,120}$/)
    .refine((value) => !/^\/(api|auth|mcp|webhooks|slack|assets)(\/|$)/.test(value), 'path is reserved')
    .optional(),
  reference: bodyKey.optional(),
  title: bodyKey,
  note: z.string().max(2000).optional(),
  type: slug.optional(),
  required: z.array(bodyKey).max(30).optional(),
  fields: z.record(slug, bodyKey).optional(),
  labels: z.record(bodyKey, z.string().min(1).max(80)).optional(),
})

const reminder = z.object({
  key: slug,
  name: z.string().trim().min(1).max(80),
  field: slug,
  days: z.number().int().min(-60).max(60),
  atHour: z.number().int().min(0).max(23).optional(),
  stages: z
    .array(z.enum(STAGES).exclude(['done']))
    .min(1)
    .max(STAGES.length)
    .optional(),
  instructions: z.string().trim().min(1).max(2000),
})

const rules = z.object({
  nudgeAtHour: z.number().int().min(0).max(23).optional(),
  nudgeAfterDays: z.number().int().min(0).max(365).optional(),
  notifyOwnerOnReply: z.boolean().optional(),
  notifyOwnerOnAssign: z.boolean().optional(),
  notifyRequester: z.boolean().optional(),
  handoffDigestAtHour: z.number().int().min(0).max(23).optional(),
  autoCloseAfterBusinessDays: z.number().int().min(0).max(365).optional(),
  reopenOnReply: z.boolean().optional(),
  stillNeededAfterDays: z.number().int().min(0).max(365).optional(),
  autoCloseNoteInThread: z.boolean().optional(),
  closeNoticeInThread: z.boolean().optional(),
  approvalsInThread: z.boolean().optional(),
  slackNotices: z.boolean().optional(),
  timeZone: z.string().max(64).optional(),
  workHours: z
    .object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) })
    .refine((hours) => hours.end > hours.start, { message: 'end must be after start' })
    .optional(),
  escalateAfterDays: z.number().int().min(1).max(365).optional(),
  operators: z.array(z.string().min(1)).max(20).optional(),
  escalation: z
    .object({
      slackMention: z.string().regex(/^[SUW][A-Z0-9]{2,}$/),
      afterBusinessDays: z.number().int().min(1).max(30).optional(),
    })
    .optional(),
  reminders: z.array(reminder).max(20).optional(),
})

const access = z.object({ members: z.array(z.string().min(1).max(120)).min(1).max(100) })

export const boardSettingsSchema = z
  .object({
    access: access.optional(),
    inputs: z.object({
      slackChannelId: z.string().max(40).optional(),
      slackDirectMessages: z.boolean().optional(),
      slackDirectMessagesInChannel: z.boolean().optional(),
      slackApp: z
        .object({
          botTokenEnv: envName('slack'),
          relaySecretEnv: envName('slack').optional(),
          appTokenEnv: envName('slack').optional(),
        })
        .optional(),
      slackThreadReplies: z.boolean().optional(),
      slackBotUserIds: z
        .array(z.string().regex(/^[UWB][A-Z0-9]{2,}$/))
        .max(20)
        .optional(),
      form: z.boolean().optional(),
    }),
    types: z.array(requestType).max(30),
    stages: z.array(stageLabel).length(STAGES.length).optional(),
    resolutionLabels: z.partialRecord(z.enum(RESOLUTIONS), z.string().trim().min(1).max(40)).optional(),
    fields: z.array(fieldDefinition).max(30),
    defaultGroupBy: z.string().optional(),
    agent: agent.optional(),
    writes: writes.optional(),
    intakes: z.array(intake).max(20).optional(),
    rotation: z.array(z.object({ personId: z.string().min(1), awayUntil: z.string().optional() })).max(50),
    rules,
  })
  .superRefine((settings, ctx) => {
    if (settings.access) {
      const members = new Set(settings.access.members)
      const attendants: [string, (string | number)[]][] = [
        ...settings.rotation.map((member, index): [string, (string | number)[]] => [
          member.personId,
          ['rotation', index, 'personId'],
        ]),
        ...settings.types.flatMap((type, index): [string, (string | number)[]][] =>
          type.ownerId ? [[type.ownerId, ['types', index, 'ownerId']]] : [],
        ),
        ...(settings.rules.operators ?? []).map((personId, index): [string, (string | number)[]] => [
          personId,
          ['rules', 'operators', index],
        ]),
      ]
      for (const [personId, path] of attendants) {
        if (!members.has(personId)) {
          ctx.addIssue({
            code: 'custom',
            path,
            message: `not a member of this restricted board: ${personId}`,
          })
        }
      }
    }
    const fieldKeys = new Set<string>()
    for (const [index, field] of settings.fields.entries()) {
      if (fieldKeys.has(field.key)) {
        ctx.addIssue({ code: 'custom', path: ['fields', index, 'key'], message: 'duplicate field key' })
      }
      fieldKeys.add(field.key)
      if (field.kind === 'select' && !field.options?.length) {
        ctx.addIssue({ code: 'custom', path: ['fields', index, 'options'], message: 'select needs options' })
      }
      if (field.groupable && field.kind !== 'select') {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', index, 'groupable'],
          message: 'only select fields group',
        })
      }
      if ((field.kind === 'list') !== (field.list !== undefined)) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', index, 'list'],
          message: 'a list field, and only a list field, needs columns',
        })
      }
      if (field.when) {
        const { when } = field
        const control = settings.fields.find((candidate) => candidate.key === when.field)
        if (control?.kind !== 'select' || control.when || control.key === field.key) {
          ctx.addIssue({
            code: 'custom',
            path: ['fields', index, 'when', 'field'],
            message: `must be another select field without a condition: ${when.field}`,
          })
        } else if (!when.values.every((value) => control.options?.some((option) => option.value === value))) {
          ctx.addIssue({
            code: 'custom',
            path: ['fields', index, 'when', 'values'],
            message: 'unknown option',
          })
        }
      }
    }
    for (const [index, field] of settings.fields.entries()) {
      if (field.kind !== 'record') continue
      if (!field.source) {
        ctx.addIssue({ code: 'custom', path: ['fields', index, 'source'], message: 'record needs a source' })
        continue
      }
      const issue = agentEndpointIssue(field.source.url)
      if (issue) ctx.addIssue({ code: 'custom', path: ['fields', index, 'source', 'url'], message: issue })
      const targets = [field.source.idField, ...Object.values(field.source.fill ?? {})]
      for (const target of targets) {
        if (target === undefined) continue
        if (target === field.key || !fieldKeys.has(target)) {
          ctx.addIssue({
            code: 'custom',
            path: ['fields', index, 'source'],
            message: `must fill another field of the board: ${target}`,
          })
        }
      }
    }
    if (settings.stages) {
      const keys = settings.stages.map((stage) => stage.key)
      if (new Set(keys).size !== keys.length) {
        ctx.addIssue({ code: 'custom', path: ['stages'], message: 'each stage appears once' })
      }
      if (keys[0] !== 'new' || keys.at(-1) !== 'done') {
        ctx.addIssue({ code: 'custom', path: ['stages'], message: 'new comes first and done comes last' })
      }
    }
    const reminderKeys = new Set<string>()
    for (const [index, entry] of (settings.rules.reminders ?? []).entries()) {
      if (reminderKeys.has(entry.key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['rules', 'reminders', index, 'key'],
          message: 'duplicate reminder key',
        })
      }
      reminderKeys.add(entry.key)
      if (settings.fields.find((field) => field.key === entry.field)?.kind !== 'date') {
        ctx.addIssue({
          code: 'custom',
          path: ['rules', 'reminders', index, 'field'],
          message: 'must be a date field',
        })
      }
    }
    const typeKeys = new Set<string>()
    for (const [index, type] of settings.types.entries()) {
      if (typeKeys.has(type.key)) {
        ctx.addIssue({ code: 'custom', path: ['types', index, 'key'], message: 'duplicate type key' })
      }
      typeKeys.add(type.key)
    }
    if (settings.defaultGroupBy) {
      const target = settings.fields.find((field) => field.key === settings.defaultGroupBy)
      if (target?.kind !== 'select') {
        ctx.addIssue({ code: 'custom', path: ['defaultGroupBy'], message: 'must be a select field' })
      }
    }
    const intakeKeys = new Set<string>()
    for (const [index, entry] of (settings.intakes ?? []).entries()) {
      if (intakeKeys.has(entry.key)) {
        ctx.addIssue({ code: 'custom', path: ['intakes', index, 'key'], message: 'duplicate intake key' })
      }
      intakeKeys.add(entry.key)
      for (const fieldKey of Object.keys(entry.fields ?? {})) {
        if (!fieldKeys.has(fieldKey)) {
          ctx.addIssue({
            code: 'custom',
            path: ['intakes', index, 'fields', fieldKey],
            message: 'unknown field',
          })
        } else if (settings.fields.find((field) => field.key === fieldKey)?.kind === 'list') {
          ctx.addIssue({
            code: 'custom',
            path: ['intakes', index, 'fields', fieldKey],
            message: 'an intake does not fill a list field',
          })
        }
      }
      if (entry.type && !typeKeys.has(entry.type)) {
        ctx.addIssue({ code: 'custom', path: ['intakes', index, 'type'], message: 'unknown type' })
      }
    }
    if (settings.writes?.enabled) {
      const issue = writesTargetIssue(settings.writes.baseUrl)
      if (issue) ctx.addIssue({ code: 'custom', path: ['writes', 'baseUrl'], message: issue })
    }
    if (settings.agent?.enabled || settings.agent?.endpoint) {
      const issue = agentEndpointIssue(settings.agent.endpoint)
      if (issue) ctx.addIssue({ code: 'custom', path: ['agent', 'endpoint'], message: issue })
    }
  })

export const boardPatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
})

const priority = z.enum(['high', 'medium', 'low'])
const fieldValues = z.record(z.string(), z.string().max(40_000))

export const createRequestSchema = z.object({
  boardId: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().max(500).optional(),
  description: z.string().max(10000).optional(),
  type: z.string().optional(),
  priority: priority.optional(),
  fields: fieldValues.optional(),
})

export const reactionSchema = z.object({
  name: z.string().regex(/^[a-z0-9_+'-]{1,80}(::skin-tone-[2-6])?$/),
  on: z.boolean(),
})

export const messageSchema = z.object({
  text: z.string().trim().min(1).max(10000),
  internal: z.boolean().optional(),
})

export const stageSchema = z.object({
  stage: z.enum(STAGES),
  resolution: z.enum(RESOLUTIONS).optional(),
})

export const ownerSchema = z.object({ ownerId: z.string().min(1).nullable() })

export const patchRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  type: z.string().optional(),
  priority: priority.optional(),
  fields: fieldValues.optional(),
})

export const moveSchema = z.object({
  boardId: z.string().min(1),
  reason: z.string().max(500).optional(),
})

export const tokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  boardId: z.string().min(1).optional(),
})

export const resolvePeopleSchema = z.object({
  ids: z.array(z.string().min(1).max(120)).min(1).max(100),
})
