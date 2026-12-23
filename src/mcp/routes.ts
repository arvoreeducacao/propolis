import { timingSafeEqual } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { bearerChallenge, personForAccessToken } from '../auth/mcp-oauth.js'
import type { Config } from '../config.js'
import { type ApiToken, verifyApiToken } from '../domain/api-tokens.js'
import { findPersonByEmail, upsertEmailPerson } from '../domain/people.js'
import { WRITE_METHODS } from '../domain/types.js'
import { MAX_WRITE_BODY_CHARS, MAX_WRITE_CALLS, MAX_WRITE_LABEL_CHARS } from '../writes/calls.js'
import { registerInitiativeTools } from './initiative-tools.js'
import { onlyReads } from './only-reads.js'
import {
  type Actor,
  assignRequestTool,
  classifyRequestTool,
  closeRequestTool,
  commentRequestTool,
  createRequestTool,
  findPeopleTool,
  findRecordsTool,
  findRequestByThreadTool,
  getApprovalTool,
  getRequestTool,
  handoffRequestTool,
  linkPullRequestTool,
  listRequestsTool,
  markDuplicateTool,
  proposeWritesTool,
  replyToRequestTool,
  requestApprovalTool,
  sendForValidationTool,
  startWorkTool,
  ToolError,
  updateStatusTool,
} from './tools.js'

const stage = z.enum(['new', 'investigating', 'doing', 'waiting_requester', 'done'])
const resolution = z.enum(['resolved', 'canceled', 'duplicate', 'unanswered'])

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

function failure(error: unknown): ToolResult {
  if (error instanceof ToolError) return { content: [{ type: 'text', text: error.message }], isError: true }
  console.error('mcp tool failed', error)
  return { content: [{ type: 'text', text: 'internal error' }], isError: true }
}

function run(operation: () => Record<string, unknown>): ToolResult {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(operation(), null, 2) }] }
  } catch (error) {
    return failure(error)
  }
}

async function runAsync(operation: () => Promise<Record<string, unknown>>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await operation(), null, 2) }] }
  } catch (error) {
    return failure(error)
  }
}

const FIELD_VALUES =
  'Custom field values by field key. A list field takes a JSON array of objects, by column key, as text'

export function createMcpServer(token: ApiToken, actor?: Actor): McpServer {
  const server = new McpServer({ name: 'propolis', version: '0.1.0' })
  server.registerTool(
    'create_request',
    {
      description:
        'Create a request on a board. The board is its id or prefix. Type and field values must match what the board defines.',
      inputSchema: {
        board: z.string().describe('Board id or prefix'),
        title: z.string().min(1).max(300).describe('Short title'),
        description: z.string().max(20000).optional().describe('What is needed, in plain text'),
        type: z.string().optional().describe('Request type key defined by the board'),
        fields: z.record(z.string(), z.string()).optional().describe(FIELD_VALUES),
        requester_slack_id: z.string().optional().describe('Slack user id of the person who asked'),
      },
    },
    (input) => run(() => createRequestTool(token, input)),
  )
  server.registerTool(
    'get_request',
    {
      ...onlyReads(token),
      description: 'Read one request with its full activity history, including internal notes.',
      inputSchema: { id: z.string().describe('Request id, for example REQ-12') },
    },
    (input) => run(() => getRequestTool(token, input)),
  )
  server.registerTool(
    'find_request_by_thread',
    {
      ...onlyReads(token),
      description:
        'Find the request opened from a Slack thread, by the channel and the ts of the thread root. Use it when you hold the Slack thread and not the request id.',
      inputSchema: {
        channel: z.string().min(1).describe('Slack channel id, for example C0123456789'),
        thread_ts: z.string().min(1).describe('ts of the thread root message'),
      },
    },
    (input) => run(() => findRequestByThreadTool(token, input)),
  )
  server.registerTool(
    'find_records',
    {
      ...onlyReads(token),
      description:
        'Search the system behind a record field of a board, such as a customer or a school in a CRM. Each record comes with its official name, its id, facts about it and `fields`: the values to pass as they are to create_request or classify_request, so the request keeps the official name and the id. Compare requests by the id, never by the name.',
      inputSchema: {
        board: z.string().describe('Board id or prefix'),
        field: z.string().describe('Key of the record field'),
        query: z.string().min(2).max(120).describe('Name, part of the name, or id'),
      },
    },
    (input) => runAsync(() => findRecordsTool(token, input)),
  )
  server.registerTool(
    'find_people',
    {
      ...onlyReads(token),
      description:
        'Find people of the workspace by Slack user id or by email. Returns the Slack id, the name and the email of each one, and in `missing` what matched nobody. Use it to go from the requester of a request to an email another system knows, or from an email to someone you can mention.',
      inputSchema: {
        slack_ids: z
          .array(z.string().regex(/^[UW][A-Z0-9]{1,20}$/))
          .max(20)
          .optional()
          .describe('Slack user ids, for example U0123456789'),
        emails: z.array(z.string().email().max(320)).max(20).optional().describe('Work emails'),
      },
    },
    (input) => runAsync(() => findPeopleTool(input)),
  )
  server.registerTool(
    'comment_request',
    {
      description:
        'Write on a request as the agent. A normal comment goes to the requester in the Slack thread. Set internal to true for a note only the team sees.',
      inputSchema: {
        id: z.string().describe('Request id'),
        text: z.string().min(1).max(20000).describe('Message text'),
        internal: z.boolean().optional().describe('True for a team-only note'),
      },
    },
    (input) => run(() => commentRequestTool(token, input, actor)),
  )
  server.registerTool(
    'reply_to_request',
    {
      description:
        'Reply to the person who opened the request, as the board agent. The text goes to the request thread in Slack and renders Markdown; each call is one message. On a board whose agent replies by tool, this is the only way to speak to the requester: a turn without this call stays silent, and your final answer becomes a note only the team sees. Files you save as outputs during the turn are attached to your last reply of that turn when it ends.',
      inputSchema: {
        id: z.string().describe('Request id'),
        text: z.string().min(1).max(20000).describe('Message to the requester, in Markdown'),
      },
    },
    (input) => run(() => replyToRequestTool(token, input)),
  )
  server.registerTool(
    'update_request_status',
    {
      description:
        'Move a request to a stage. Use resolution only with stage done. Optionally set the owner by Slack user id.',
      inputSchema: {
        id: z.string().describe('Request id'),
        stage: stage.describe('Target stage'),
        resolution: resolution.optional().describe('Why it closed, only with stage done'),
        owner: z.string().optional().describe('Slack user id of the new owner'),
      },
    },
    (input) => run(() => updateStatusTool(token, input)),
  )
  server.registerTool(
    'list_requests',
    {
      ...onlyReads(token),
      description:
        'List requests, newest activity first. Filter by board, stage and open or closed. Use query to find the past requests about a school, a person or a subject.',
      inputSchema: {
        board: z.string().optional().describe('Board id or prefix'),
        stage: stage.optional().describe('Only this stage'),
        open: z.boolean().optional().describe('True for open requests, false for closed ones'),
        query: z
          .string()
          .max(200)
          .optional()
          .describe(
            'Words to look for in the id, the title, the summary and the record fields. Every word must match; accents and case do not matter. Count is the total found, even above the limit.',
          ),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum results, default 25'),
      },
    },
    (input) => run(() => listRequestsTool(token, input)),
  )
  server.registerTool(
    'handoff_request',
    {
      description:
        'Record a handoff to the engineering team with a title, a diagnosis and an optional ready-to-use prompt.',
      inputSchema: {
        id: z.string().describe('Request id'),
        title: z.string().min(1).max(300).describe('Handoff title'),
        diagnosis: z.string().min(1).max(20000).describe('What you found'),
        prompt: z.string().max(20000).optional().describe('A prompt another agent can run'),
      },
    },
    (input) => run(() => handoffRequestTool(token, input)),
  )
  server.registerTool(
    'assign_request',
    {
      description: 'Set the owner of a request.',
      inputSchema: {
        id: z.string().describe('Request id'),
        owner_slack_id: z.string().describe('Slack user id of the new owner'),
      },
    },
    (input) => run(() => assignRequestTool(token, input)),
  )
  server.registerTool(
    'classify_request',
    {
      description:
        'Set the title, type, priority or custom fields of a request. Values must match what the board defines; fields not sent keep their value.',
      inputSchema: {
        id: z.string().describe('Request id'),
        title: z.string().optional().describe('Short title for the request, up to 80 characters'),
        type: z.string().optional().describe('Request type key defined by the board'),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('Priority'),
        fields: z.record(z.string(), z.string()).optional().describe(FIELD_VALUES),
      },
    },
    (input) => run(() => classifyRequestTool(token, input, actor)),
  )
  server.registerTool(
    'start_work',
    {
      description:
        'Assign the request to the person in the actor header and move it to doing. Call it right before changing code or data. Refuses a request owned by someone else.',
      inputSchema: { id: z.string().describe('Request id') },
    },
    (input) => run(() => startWorkTool(token, actor, input)),
  )
  server.registerTool(
    'link_pull_request',
    {
      description:
        'Link a GitHub pull request to a request. The first link moves it to doing and tells the requester in plain words that the fix went to review.',
      inputSchema: {
        id: z.string().describe('Request id'),
        url: z.string().url().describe('GitHub pull request URL'),
      },
    },
    (input) => run(() => linkPullRequestTool(token, actor, input)),
  )
  server.registerTool(
    'send_for_validation',
    {
      description:
        'Tell the requester in the Slack thread that the fix is live and move the request to waiting_requester. It does not close the request.',
      inputSchema: { id: z.string().describe('Request id') },
    },
    (input) => run(() => sendForValidationTool(token, actor, input)),
  )
  server.registerTool(
    'close_request',
    {
      description: 'Close a request. Resolution defaults to resolved.',
      inputSchema: {
        id: z.string().describe('Request id'),
        resolution: z.enum(['resolved', 'canceled', 'unanswered']).optional().describe('Why it closed'),
      },
    },
    (input) => run(() => closeRequestTool(token, actor, input)),
  )
  server.registerTool(
    'mark_duplicate',
    {
      description:
        'Close a new request as a duplicate of an older open one and tell the requester in the Slack thread.',
      inputSchema: {
        id: z.string().describe('The new request to close'),
        canonical_id: z.string().describe('The older open request that stays'),
        reason: z.string().max(2000).optional().describe('One sentence for the requester'),
      },
    },
    (input) => run(() => markDuplicateTool(token, actor, input)),
  )
  server.registerTool(
    'request_approval',
    {
      description:
        'Ask the owner of a request to approve an action before you take it. The card goes by direct message to the owner, or to the request thread mentioning the owner when the board asks for it. A request without an owner gets one from the rotation, so do not hand it off for the same decision: the person would get two messages. An owner outside the board team (rotation or operators) cannot approve. Only the owner can decide. The decision comes back as the request.approval_decided event; read it with get_approval.',
      inputSchema: {
        id: z.string().describe('Request id'),
        title: z.string().min(1).max(150).describe('What needs approval, in one line'),
        text: z.string().min(1).max(3000).describe('What happens after approval, in plain text'),
        link_url: z.string().url().optional().describe('An https link with the details'),
        link_label: z.string().min(1).max(60).optional().describe('Label of the link'),
        subject: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe('Flat key and value data that identifies what is approved, returned as is'),
      },
    },
    (input) => runAsync(() => requestApprovalTool(token, input)),
  )
  server.registerTool(
    'get_approval',
    {
      ...onlyReads(token),
      description:
        'Read one approval of a request: pending, approved or declined, who asked, who decided and when.',
      inputSchema: {
        id: z.string().describe('Request id'),
        approval_id: z.string().describe('The approval_id returned by request_approval'),
      },
    },
    (input) => run(() => getApprovalTool(token, input)),
  )
  server.registerTool(
    'propose_writes',
    {
      description: `Propose changes in the system this board writes to, for the person who opened the request to confirm. Propolis posts a card with Confirm and Cancel in the request thread; nothing changes until that person presses Confirm, and the calls then run in order, in the name of whoever confirmed, stopping at the first failure. Only boards with writes turned on accept it. A new card on the same request replaces a pending one; a card expires after 24 hours. The result comes back as the request.writes_settled event, with the HTTP status and message of each call. Never tell the requester that something changed before that event.`,
      inputSchema: {
        id: z.string().describe('Request id'),
        label: z
          .string()
          .min(1)
          .max(MAX_WRITE_LABEL_CHARS)
          .describe(
            'What the change does, for the person who confirms, in their language and in one or two sentences, with the identifiers you checked',
          ),
        calls: z
          .array(
            z.object({
              method: z.enum(WRITE_METHODS).describe('HTTP method'),
              path: z
                .string()
                .min(1)
                .max(500)
                .describe('Route path under the board write prefix, with real ids'),
              body: z
                .union([z.record(z.string(), z.unknown()), z.array(z.unknown())])
                .optional()
                .describe(`JSON body the screen sends, up to ${MAX_WRITE_BODY_CHARS} characters`),
            }),
          )
          .min(1)
          .max(MAX_WRITE_CALLS)
          .describe('The calls, in the order they must run'),
      },
    },
    (input) => runAsync(() => proposeWritesTool(token, input)),
  )
  if (!token.boardId) registerInitiativeTools(server, token, actor)
  return server
}

const ACTOR_HEADERS = ['x-propolis-actor-email', 'x-pedidos-actor-email']

function serviceTokenMatches(raw: string): boolean {
  const received = Buffer.from(raw)
  return (process.env.MCP_SERVICE_TOKENS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .some((value) => {
      const expected = Buffer.from(value)
      return expected.length === received.length && timingSafeEqual(expected, received)
    })
}

function actorFrom(headers: Headers): Actor | undefined {
  const email = ACTOR_HEADERS.map((name) => headers.get(name)?.trim().toLowerCase()).find(
    (value) => value && /^[^@\s]+@[^@\s]+$/.test(value),
  )
  if (!email) return undefined
  const person = findPersonByEmail(email) ?? upsertEmailPerson({ email, name: email.split('@')[0] as string })
  return { personId: person.id, name: person.name }
}

export function authenticate(
  authorization: string | undefined,
  headers: Headers,
): { token: ApiToken; actor?: Actor } | undefined {
  const raw = bearer(authorization)
  if (!raw) return undefined
  if (serviceTokenMatches(raw)) {
    return {
      token: { id: 'service', name: 'service', createdAt: new Date(0).toISOString() },
      actor: actorFrom(headers),
    }
  }
  const person = personForAccessToken(raw)
  if (person) {
    return {
      token: {
        id: `oauth:${person.id}`,
        name: person.name,
        personId: person.id,
        createdAt: person.createdAt,
      },
      actor: { personId: person.id, name: person.name },
    }
  }
  const token = verifyApiToken(raw)
  return token ? { token } : undefined
}

function bearer(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+(.+)$/i)
  return match?.[1]
}

export function mcpRoutes(config: Config): Hono {
  const app = new Hono()
  const challenge = bearerChallenge((config.baseUrl ?? '').replace(/\/$/, ''))
  app.all('*', async (c) => {
    const auth = authenticate(c.req.header('authorization'), c.req.raw.headers)
    if (!auth) {
      return c.json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null }, 401, {
        'www-authenticate': challenge,
      })
    }
    const server = createMcpServer(auth.token, auth.actor)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await server.close()
    }
  })
  return app
}
