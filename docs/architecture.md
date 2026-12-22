# Architecture

One Node process with a SQLite file, or a PostgreSQL database when `DATABASE_URL` is set (see `docs/configuration.md`). Modules talk through the domain layer and the in-process event bus.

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
| Storage | `src/db` | SQLite and PostgreSQL behind one synchronous interface, the schema of both, and the copy from SQLite to PostgreSQL |

## Events

The domain emits `request.created`, `request.assigned`, `request.commented`, `request.status_changed`, `request.handed_off`, `request.closed` and `request.approval_decided`. Listeners must be idempotent: the Slack module and the agent dispatcher both listen.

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

When the new request or the new message has attachments, `input` becomes one user message whose content is the text (`input_text`) followed by one part per file:

- A Slack file is downloaded with the bot token of the board's own Slack app, or the main app's, and sent inline: an image (PNG, JPEG, GIF, WebP) as `input_image` with a base64 `data:` URL in `image_url`, any other file (PDF, CSV, spreadsheet, video and the rest) as `input_file` with `filename` and a base64 `data:` URL in `file_data`. Slack files are never made public.
- A file at another `https` address goes as that address: `input_image` with `image_url`, or `input_file` with `file_url`.
- At most 10 files, 25 MB each and 30 MB in all go in one call. The text names every attachment, and lists the ones that were not sent and why (too large, could not be downloaded), so the agent can ask for a smaller copy.

`agent.endpoint` is the base URL (an address that already ends in `/responses` works too). Without `agent.model` the first format stays, and the text only names the attachments:

```
POST {agent.endpoint}
{ "text": "...", "threadKey": "{request id}", "metadata": { "requestId": "...", "event": "..." } }
-> 202 { "messageId": "...", "status": "queued" }
```

`409` with `agent_paused` or `agent_over_cap`, and `429` with `insufficient_quota`, are recorded and not retried right away. When the reason is the daily spending limit (also `failed_limit_reached` in a failed answer), the request gets a team note and nobody gets a direct message. When the last message came from the requester, the thread also gets one line a day that says the answer comes on the next working day. From the next working day on, the board wakes the agent again, one request per minute in work hours, with a `request.reminder_due` event.

With `agent.triage` on, a new message from people (`request.commented`) first goes to the board's classifiers, which answer the board's yes or no questions about it. A held message is recorded as a `skipped` delivery and a team note with the reason, and the agent is not called. Any triage failure wakes the agent. With `agent.triage.intakeQuestions`, the same classifiers screen a new top-level message in the board channel before it becomes a request; a held message opens no request and posts nothing. See `docs/configuration.md`.

Inbound, the agent posts to `POST /webhooks/agents/{boardId}`, signed with the board secret (`agent.secretEnv`). Two formats are accepted:

- Standard Webhooks, as OpenAI sends them: `webhook-id`, `webhook-timestamp` and `webhook-signature` (`v1,` plus the base64 HMAC-SHA256 of `{id}.{timestamp}.{body}`, keyed with the base64 part of a `whsec_` secret). The body is an event like `{ "type": "response.completed" | "response.failed", "data": { "id": "resp_..." } }`. Propolis reads the response with `GET {agent.endpoint}/responses/{id}` and the agent token, finds the request in `metadata.requestId` and posts the `output_text` of the answer. Other event types are accepted and ignored. A response that cannot be read answers `502`, so the sender retries.
- The first format: `x-agent-signature` (HMAC-SHA256 of `{timestamp}.{body}`, hex, with or without `sha256=`) and `x-agent-timestamp`, body `{ "event": "answer.done" | "answer.failed", "messageId", "text" | "answer", "metadata": { "requestId" } }`.

One agent can serve more than one board. An agent platform often has a single webhook address per agent, so the answer about a request of another board is also accepted, as long as that board has the same agent on: the same `agent.endpoint`, `agent.model` and `agent.secretEnv`. The answer then follows the reply mode of the board of the request. Any other board is ignored.

Calls older than five minutes are rejected. An empty answer means the agent chose not to answer: it is accepted and nothing is posted. Each answer is posted once, even when it arrives again.

`agent.replyMode` decides what happens to the answer:

- `output`, the default: the answer is posted to the request thread as the agent.
- `tool`: the agent speaks to the requester only by calling the `reply_to_request` MCP tool, with the agent voice, Markdown and the same Slack name and picture. The answer of the turn is never posted; when it is not empty it becomes an internal note by the agent. A turn without a `reply_to_request` call is silence, not a failure. Files the agent cites in the answer go to its last reply of that turn (replies at or after the response `created_at`); without a reply they are listed in an internal note and not sent. `response.failed` and `answer.failed` work the same in both modes.

While an Open Responses agent works on a request that has a Slack thread, Propolis shows it in the thread. When the agent accepts the call with a response id, Propolis opens an agent session on the thread (`agents.sessions.setStatus` with `processing`), sets the thread status (`assistant.threads.setStatus`) to a short "reading the request" line, and reads `GET {agent.endpoint}/responses/{id}` every few seconds. The last `summary_text` of a `reasoning` output item in an `in_progress` response becomes the status, as one line of at most 120 characters ending in an ellipsis; the same line is sent again every minute so Slack does not let it expire. When the response is no longer `queued` or `in_progress`, after five reads in a row that fail, or after 30 minutes, the status is cleared and the session goes back to `active`. The watch lives in the process, so a restart drops it and Slack clears the status on its own.

The session gives the thread a stop button. Slack sends `agent_session_stopped` with the channel and the thread; Propolis finds the request of that thread, calls `POST {agent.endpoint}/responses/{id}/cancel` with the agent token, clears the status and adds an internal note with the name of who stopped it. When the agent answers `cancelled`, the delivery becomes `cancelled`, so the request no longer counts as being worked on; otherwise the note says the agent did not confirm and the answer may still come. A stop in a thread with no running response does nothing.

MCP tools: `create_request`, `get_request`, `find_request_by_thread`, `comment_request`, `reply_to_request`, `classify_request`, `update_request_status`, `list_requests`, `handoff_request`, `assign_request`, `start_work`, `link_pull_request`, `send_for_validation`, `close_request`, `mark_duplicate`, `request_approval`, `get_approval`, `propose_writes`.

## Approvals

An agent can ask a person to approve an action before it takes it. `request_approval` takes a title, a plain text, an optional https link and an optional flat `subject` that identifies what is approved, and returns an `approval_id`. The approver is the owner of the request, and the owner must be on the board team: a member of the rotation or one of the operators. A request without an owner gets one from the rotation at that moment, and the approval card is the only message that person gets. An owner outside the board team makes the call fail.

The card goes by direct message to the owner, with two buttons, approve and decline. On a board with `rules.approvalsInThread`, it goes to the request thread instead and mentions the owner, so the team sees what was asked; a request without a thread still gets the direct message. Only the owner can decide, and only once; a second click, or a click from anyone else, changes nothing and gets a private reply. The decision is recorded on the request, replaces the buttons in the card, and reaches the board agent as the `request.approval_decided` event. `get_approval` reads the state of one approval: pending, approved or declined, with who asked, who decided and when.

## Changes the requester confirms

`propose_writes` lets the board agent change another system without holding its key. The proposal, with its calls, is stored in `write_proposals`; the card in the request thread carries only the proposal id. A click is checked against the requester of the request and the board operators, the status moves from `pending` to `running` in one conditional update, so a second click never runs the calls again, and the calls go out from Propolis with the board key and the e-mail of whoever clicked. The settled state (`done`, `failed`, `cancelled`, `superseded`, `expired` or `interrupted`) is recorded on the request as `writes_settled`; `done`, `failed` and `interrupted` also reach the agent as the `request.writes_settled` event. The rules tick expires cards older than 24 hours and closes runs older than 30 minutes. Settings are in `docs/configuration.md`.
