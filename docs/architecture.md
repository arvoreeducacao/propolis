# Architecture

One Node process with a SQLite file. Modules talk through the domain layer and the in-process event bus.

| Module | Path | Role |
|---|---|---|
| Domain | `src/domain` | Boards, requests, activities, people, API tokens, the event bus |
| HTTP | `src/server` | Hono app, the JSON API used by the web UI |
| Web | `web` | React UI: boards, request page, board settings, sign-in |
| Auth | `src/auth` | Sign in with Slack (OpenID Connect plus user scopes), sessions |
| Slack | `src/slack` | Socket Mode app: channel and DM intake, thread sync both ways, direct-message notices |
| Agents | `src/agents` | Outbound webhooks to board agents and inbound answers |
| MCP | `src/mcp` | Streamable HTTP MCP server for agents |
| Intake | `src/intake` | Requests posted by other systems, mapped to board fields |
| Rules | `src/rules` | Scheduled rules per board |
| Import | `src/import` | One-off import from a JSON export |

## Events

The domain emits `request.created`, `request.assigned`, `request.commented`, `request.status_changed`, `request.handed_off` and `request.closed`. Listeners must be idempotent: the Slack module and the agent dispatcher both listen.

## Agent protocol

Outbound, for every event on a board with an agent:

```
POST {agent.endpoint}
Authorization: Bearer {token from agent.tokenEnv}
Idempotency-Key: {request id}:{event}:{activity id}
{ "text": "...", "threadKey": "{request id}", "metadata": { "requestId": "...", "event": "..." } }
-> 202 { "messageId": "...", "status": "queued" }
```

`409` with `agent_paused` or `agent_over_cap` is recorded and not retried.

Inbound, the agent posts its answer to `POST /webhooks/agents/{boardId}` with `x-agent-signature` (HMAC-SHA256 of `{timestamp}.{body}` with the board secret) and `x-agent-timestamp` in seconds. Answers older than five minutes are rejected. An `answer.done` with empty text means the agent chose not to answer: it is accepted and nothing is posted. Body: `{ "event": "answer.done" | "answer.failed", "messageId", "text", "metadata": { "requestId" } }`.

MCP tools: `create_request`, `get_request`, `comment_request`, `classify_request`, `update_request_status`, `list_requests`, `handoff_request`, `assign_request`, `start_work`, `link_pull_request`, `send_for_validation`, `close_request`, `mark_duplicate`.
