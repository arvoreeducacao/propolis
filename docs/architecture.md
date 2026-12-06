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

Outbound, for every event on a board with an agent. With `agent.model` set, Propolis speaks [Open Responses](https://www.openresponses.org/specification), the open standard built from the OpenAI Responses API, so any agent that does works. `background`, `conversation` and `Idempotency-Key` are OpenAI extensions outside the specification; an agent without them still answers, but only through the webhook:

```
POST {agent.endpoint}/responses
Authorization: Bearer {token from agent.tokenEnv}
Idempotency-Key: {request id}:{event}:{activity id}
{ "model": "{agent.model}", "input": "...", "background": true, "conversation": "{request id}",
  "metadata": { "requestId": "...", "event": "..." } }
-> 200 { "id": "resp_...", "object": "response", "status": "queued", ... }
```

`agent.endpoint` is the base URL (an address that already ends in `/responses` works too). Without `agent.model` the first format stays:

```
POST {agent.endpoint}
{ "text": "...", "threadKey": "{request id}", "metadata": { "requestId": "...", "event": "..." } }
-> 202 { "messageId": "...", "status": "queued" }
```

`409` with `agent_paused` or `agent_over_cap`, and `429` with `insufficient_quota`, are recorded and not retried.

Inbound, the agent posts to `POST /webhooks/agents/{boardId}`, signed with the board secret (`agent.secretEnv`). Two formats are accepted:

- Standard Webhooks, as OpenAI sends them: `webhook-id`, `webhook-timestamp` and `webhook-signature` (`v1,` plus the base64 HMAC-SHA256 of `{id}.{timestamp}.{body}`, keyed with the base64 part of a `whsec_` secret). The body is an event like `{ "type": "response.completed" | "response.failed", "data": { "id": "resp_..." } }`. Propolis reads the response with `GET {agent.endpoint}/responses/{id}` and the agent token, finds the request in `metadata.requestId` and posts the `output_text` of the answer. Other event types are accepted and ignored. A response that cannot be read answers `502`, so the sender retries.
- The first format: `x-agent-signature` (HMAC-SHA256 of `{timestamp}.{body}`, hex, with or without `sha256=`) and `x-agent-timestamp`, body `{ "event": "answer.done" | "answer.failed", "messageId", "text" | "answer", "metadata": { "requestId" } }`.

Calls older than five minutes are rejected. An empty answer means the agent chose not to answer: it is accepted and nothing is posted. Each answer is posted once, even when it arrives again.

MCP tools: `create_request`, `get_request`, `comment_request`, `classify_request`, `update_request_status`, `list_requests`, `handoff_request`, `assign_request`, `start_work`, `link_pull_request`, `send_for_validation`, `close_request`, `mark_duplicate`.
