import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { Config } from '../config.js'
import { type ApiToken, verifyApiToken } from '../domain/api-tokens.js'
import {
  ToolError,
  assignRequestTool,
  commentRequestTool,
  createRequestTool,
  getRequestTool,
  handoffRequestTool,
  listRequestsTool,
  updateStatusTool,
} from './tools.js'

const stage = z.enum(['new', 'investigating', 'doing', 'waiting_requester', 'done'])
const resolution = z.enum(['resolved', 'canceled', 'duplicate', 'unanswered'])

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

function run(operation: () => Record<string, unknown>): ToolResult {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(operation(), null, 2) }] }
  } catch (error) {
    if (error instanceof ToolError) return { content: [{ type: 'text', text: error.message }], isError: true }
    console.error('mcp tool failed', error)
    return { content: [{ type: 'text', text: 'internal error' }], isError: true }
  }
}

export function createMcpServer(token: ApiToken): McpServer {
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
        fields: z.record(z.string(), z.string()).optional().describe('Custom field values by field key'),
        requester_slack_id: z.string().optional().describe('Slack user id of the person who asked'),
      },
    },
    (input) => run(() => createRequestTool(token, input)),
  )
  server.registerTool(
    'get_request',
    {
      description: 'Read one request with its full activity history, including internal notes.',
      inputSchema: { id: z.string().describe('Request id, for example REQ-12') },
    },
    (input) => run(() => getRequestTool(token, input)),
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
    (input) => run(() => commentRequestTool(token, input)),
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
      description: 'List requests, newest activity first. Filter by board, stage and open or closed.',
      inputSchema: {
        board: z.string().optional().describe('Board id or prefix'),
        stage: stage.optional().describe('Only this stage'),
        open: z.boolean().optional().describe('True for open requests, false for closed ones'),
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
  return server
}

function bearer(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+(.+)$/i)
  return match?.[1]
}

export function mcpRoutes(_config: Config): Hono {
  const app = new Hono()
  app.all('*', async (c) => {
    const raw = bearer(c.req.header('authorization'))
    const token = raw ? verifyApiToken(raw) : undefined
    if (!token) {
      return c.json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null }, 401, {
        'www-authenticate': 'Bearer',
      })
    }
    const server = createMcpServer(token)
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
