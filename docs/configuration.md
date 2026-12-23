# Configuration

Própolis reads its configuration from environment variables.

| Variable                                                  | Required           | What it does                                                                                     |
| --------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------ |
| `BASE_URL`                                                | yes                | Public address of the board, used for sign-in callbacks and links.                               |
| `SESSION_SECRET`                                          | yes                | Signs session and sign-in state cookies.                                                         |
| `PORT`                                                    | no                 | HTTP port, default `3000`.                                                                       |
| `DATA_DIR`                                                | no                 | Folder of the SQLite database.                                                                   |
| `DATABASE_URL`                                            | no                 | `postgres://` address. When set, Própolis stores everything in PostgreSQL instead of the SQLite file. See [Storage](#storage). |
| `DATABASE_IAM_AUTH`                                       | no                 | `true` to sign in to Amazon RDS with an IAM token instead of a password. See [Storage](#storage). |
| `DATABASE_IAM_REGION`                                     | with IAM           | Region that signs the token. Falls back to `AWS_REGION`, then `AWS_DEFAULT_REGION`.              |
| `LOCALE`                                                  | no                 | `en` or `pt-BR` for messages sent to Slack.                                                      |
| `BOOTSTRAP_FILE`                                          | no                 | JSON file with the boards to create at start. A board that already exists is left as it is. See `examples/boards.json`. |
| `AUTH_PROVIDERS`                                          | no                 | Comma list of sign-in providers to offer: `slack`, `google`. Default: every configured provider. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                | for Google sign-in | OAuth client. Redirect URI: `<BASE_URL>/auth/google/callback`.                                   |
| `GOOGLE_ALLOWED_DOMAINS`                                  | for Google sign-in | Comma list of e-mail domains allowed to sign in.                                                 |
| `GOOGLE_APP_CLIENT_IDS`                                   | no                 | Comma list of OAuth clients of the company phone app. Turns on `POST /auth/app`.                 |
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`                      | for Slack          | Bot token and Socket Mode app token.                                                             |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_TEAM_ID` | for Slack sign-in  | OAuth app for signing in with Slack.                                                             |
| `MCP_SERVICE_TOKENS` | no | Comma list of shared tokens for `/mcp`. With one, the header `X-Propolis-Actor-Email` says which person acts. |
| `COLMEIA_API_KEY` | no | Key for the read-only `/internal/colmeia` routes, sent in the `x-api-key` header. `users` lists the people who ever signed in, `work` lists what a person finished in a period, without restricted boards, and `requests` lists the open requests a person asked for on one board, with the name, the description and the form address of the board. Empty: the routes answer 401. |
| `AGENT_SIGNATURE_HEADER_PREFIX`                           | no                 | Header prefix of the first webhook format, default `x-agent`. Standard Webhooks need no setting. |
| `AGENT_ALLOWED_HOSTS`                                     | no                 | Comma list of the only hosts a board agent may call. See [Agent endpoint](#agent-endpoint).      |
| `AGENT_TRIAGE_URL`, `AGENT_TRIAGE_API_KEY`                | for triage         | Base URL and key of the API the triage classifiers call. See [Screening messages before the agent](#screening-messages-before-the-agent). |
| `PHONE_NOTICES_URL`, `PHONE_NOTICES_TOKEN_FILE` | for phone notices | Address that takes the phone notices, and the file with the token sent to it. Both, or nothing is sent. See [Phone notices](#phone-notices). |
| `WRITES_ALLOWED_HOSTS`                                    | for writes         | Comma list of the only hosts a board may send confirmed changes to. See [Changes the requester confirms](#changes-the-requester-confirms). |

## Secrets named in board settings

Board settings never hold a secret, only the name of the environment variable that holds it. Each kind of name must start with its own prefix, both when the settings are saved and when Própolis reads the value, so a board can never point at a variable meant for something else, such as `SESSION_SECRET` or `SLACK_BOT_TOKEN`:

| Setting                                                          | Prefix              |
| ---------------------------------------------------------------- | ------------------- |
| `agent.tokenEnv`, `agent.secretEnv`                              | `PROPOLIS_AGENT_`   |
| `intakes[].tokenEnv`                                             | `PROPOLIS_INTAKE_`  |
| `inputs.slackApp.botTokenEnv`, `appTokenEnv`, `relaySecretEnv`   | `PROPOLIS_SLACK_`   |
| `writes.keyEnv`                                                  | `PROPOLIS_WRITES_`  |
| `fields[].source.tokenEnv`                                       | `PROPOLIS_RECORDS_` |

A name without its prefix is refused on save and read as empty.

The value can also live in a file: set `<name>_FILE` in the environment with the path, and leave `<name>` out. Própolis reads the file on every use, so a credential that expires and is renewed on disk, such as a Kubernetes service account token, needs no restart and no stored secret. Board settings only ever carry the name, never the path.

## Stages of a board

Every board has the same five stages, because the rules, the reminders and the agent depend on them. A board can show them with its own names and in its own order. Set them in the board settings, or with `stages`:

```json
{
  "stages": [
    { "key": "new", "label": "Received" },
    { "key": "investigating", "label": "Waiting for approval" },
    { "key": "waiting_requester", "label": "Scheduling" },
    { "key": "doing", "label": "Scheduled" },
    { "key": "done", "label": "Closed" }
  ],
  "resolutionLabels": { "resolved": "Happened", "canceled": "Did not happen" }
}
```

The list has the five stages once each. `new` stays first and `done` stays last. The names appear on the board, on the request, in the list of the person and in the nudges. The agent gets both the key and the name, and keeps using the key in its tools. Without `stages`, the board uses the default names, in the language of the person.

## Restricted boards

Everyone who signs in reads and changes every board. A board that takes private matters can name who attends it:

```json
{ "access": { "members": ["slack:U0123456789", "slack:U9876543210"] } }
```

- **Members** see every request, and only they change the settings, the members and the tokens of the board. The people of the rotation, the owners of the types and the operators must be members, and only a member can own a request.
- **Anyone else** can still open a request through the form, and then sees and answers only their own requests. They do not see internal notes, handoffs, the work of the agent, the members or the settings, and they cannot change the stage, the owner or the fields.
- **MCP** opens the board to a token issued for that board and to a member who signed in. A token for every board and a service token stay out, even when the service token names a member in the actor header, because that header is not proof of who is asking.
- **Requesters** see the title, the text, the type, the priority, the fields and the stage of their request, also when a member changes them, so write team remarks in an internal note. They cannot look up the records of a record field.
- **Intake** takes only the secret of the intake or a token issued for the board. A token for every board stays out.
- **Reply notices** in Slack say who replied and link to the request, without its title or the text of the reply.
- **Slack shortcuts** do not offer a restricted board. If the board has a Slack channel, its cards go to that channel, so everyone in the channel reads them: the settings take only a private channel that the app is in.
- **Moving** a request out to an open board shows it to everyone, and the board says so before the move. A request moved in leaves the closed original where it was, and whoever could read it still can. In both directions the Slack thread stays behind, so a reply on one side never reaches the other.
- **Initiatives** leave out a linked request, and the line of the history about it, for whoever cannot read it.

A board is restricted only when it is created, through `BOOTSTRAP_FILE`. The settings page changes the members, but never opens a restricted board and never closes an open one, so nobody loses a board by mistake.

## Agent endpoint

Própolis sends the agent token to `agent.endpoint`, so the address is checked on save and again on every connection, redirects included:

- With `AGENT_ALLOWED_HOSTS`, the endpoint host must be on that list. Listed hosts are trusted: they may use `http` and private addresses, for an agent inside the same cluster.
- Without it, the endpoint must use `https` when `NODE_ENV` is `production`, and every address its host resolves to must be public. Loopback, private, link-local (cloud metadata included), shared and reserved ranges are refused after the DNS lookup, before connecting.

## Storage

Without `DATABASE_URL`, Própolis keeps its data in `propolis.sqlite` inside `DATA_DIR`, so a local run needs no database server. With `DATABASE_URL`, it uses PostgreSQL (the tests run on version 17) and creates its tables at start. TLS options go in the address, for example `?sslmode=verify-full&sslrootcert=/path/to/ca.pem`.

With `DATABASE_IAM_AUTH=true`, Própolis signs in to Amazon RDS with an IAM token. `DATABASE_URL` then names the host, port, database and user, with no password (`postgres://propolis_app@db.example.com:5432/propolis`). Each new connection gets a fresh token from the AWS credentials of the process (for example the role of the Kubernetes service account), always over TLS that verifies the server against the Amazon RDS certificates. Without the variable, `DATABASE_URL` works as a plain PostgreSQL address, password included.

Both databases hold the same tables. Every query runs on one connection and waits for its answer, the same way the SQLite file works, so the domain code stays synchronous. A dropped connection is opened again on the next query.

### Moving from SQLite to PostgreSQL

`pnpm run db:copy-to-postgres` copies a SQLite file into an empty PostgreSQL database: same tables, same ids, id counters moved past the copied rows, and a row count per table at the end. It reads a snapshot of the file and never changes it. It refuses a database that already has rows, and writes nothing if any row fails.

1. Stop writes to the board, or accept that what changes after the snapshot stays behind.
2. Copy, before Própolis ever starts on the new database (at start it would create the bootstrap boards, and the copy refuses a database with rows):

   ```bash
   DATABASE_URL=postgres://user:password@host:5432/propolis pnpm run db:copy-to-postgres -- --from data/propolis.sqlite
   ```

   Without `--from`, it reads `propolis.sqlite` in `DATA_DIR`. It exits with code 1 when a count differs.
3. Start Própolis with the same `DATABASE_URL`.

## Boards from the bootstrap file

`BOOTSTRAP_FILE` only seeds boards. At start, Própolis creates each board of the file whose id does not exist yet. A board that already exists is never changed by the file, so what people edit in the board settings stays after a restart or a deploy. To change an existing board, use its settings page or the API.

## Google sign-in linked to Slack

With `AUTH_PROVIDERS=google` and a Slack bot, a person signs in with Google and Própolis finds their Slack user by e-mail (`users.lookupByEmail`). They become the same person who writes in the Slack channel, so their requests, mentions and direct messages match. What they write on the board goes to the Slack thread through the bot, with their name and photo.

Bot scopes for this: `users:read.email` and `chat:write.customize`, on top of the scopes in the app manifest.

## Posts from other apps

Messages from bots are ignored unless the board lists the bot. Put the bot user id (`U…`) or bot id (`B…`) of a form or another app in `inputs.slackBotUserIds`, and each top-level post it makes in the board channel opens a request. Replies of bots in a thread stay ignored. When the post has blocks, the request text comes from its section, context and link button blocks, and image blocks become attachments.

A thread reply that an app sends with a person's own token, such as a desktop client or an assistant that writes for that person, counts as a reply from the person. Própolis asks Slack (`users.info`) whether the author is a bot and keeps the answer in memory. Top-level posts sent that way still open nothing.

## Agent name in Slack

Agent answers go to the thread through the bot. Set `agent.slackUsername` and `agent.slackIconUrl` to show them under the agent's own name and picture instead of the app's. This needs the `chat:write.customize` scope.

## How the agent replies

By default the agent's final answer of each turn goes to the request thread. Set `agent.replyMode` to `tool` and the agent speaks to the requester only when it calls `reply_to_request`; its final answer becomes a team note, and a turn without the call stays silent. Change the agent instructions before switching, or the agent goes quiet. See `docs/architecture.md`.

## Rules for agent replies

`agent.replyRules` checks every text the agent sends to the requester, through `reply_to_request` or a `comment_request` that is not internal, and the label of a `propose_writes` card. A text that breaks a rule is not sent: the tool answers with the reason, so the agent rewrites it in the same turn.

```json
"replyRules": {
  "linkOrigins": ["https://app.example.com"],
  "blockedPhrases": ["I changed", "done:"]
}
```

- `linkOrigins`: the only origins a link may point to. Any other link, with a scheme or starting with `www.`, refuses the text.
- `blockedPhrases`: words or phrases matched as whole words, ignoring case, accents and the number of spaces.

## People whose messages do not wake the agent

`agent.quietPeople` lists person ids (`slack:U...`). A thread message from one of them never wakes the agent and stops a turn that is running, as the stop button does, so a person who takes over a thread is not answered over. Their messages stay in the request history. The rule does not apply to a request the person opened.

## Changes the requester confirms

A board can let its agent change another system, with the person who opened the request in control. Set `writes`:

```json
"writes": {
  "enabled": true,
  "name": "Orders",
  "baseUrl": "http://orders.internal:3001",
  "pathPrefix": "/api/admin/orders/",
  "keyEnv": "PROPOLIS_WRITES_ORDERS_KEY",
  "keyHeader": "x-service-key",
  "actorEmailHeader": "x-actor-email",
  "forbidden": [{ "method": "DELETE", "path": "/api/admin/orders/orders/:id", "reason": "cancel the order instead" }]
}
```

- The agent calls `propose_writes` with a label of up to 300 characters and up to 20 calls (`POST`, `PUT`, `PATCH` or `DELETE`, a path under `pathPrefix`, an optional JSON body of up to 20,000 characters). Paths with `..`, `//`, a query or a trailing slash are refused, and so are the `forbidden` calls; `:name` in a forbidden path matches one segment, and the match ignores case.
- Propolis posts a card with Confirm and Cancel in the request thread. Nothing runs until the requester presses Confirm; the requester or one of `rules.operators` can cancel. The card expires after 24 hours, and a new card on the same request replaces a pending one.
- On Confirm, Propolis takes the e-mail of whoever clicked from Slack, or from the person record, never from the agent, and refuses without one. It calls `{baseUrl}{path}` for each call in order with `keyHeader` set to the value of `keyEnv` and `actorEmailHeader` set to that e-mail, without following redirects, and stops at the first answer that is not 2xx. The card shows the result, and the agent gets a new turn with the `request.writes_settled` event and the status and message of each call.
- `baseUrl` must be on `WRITES_ALLOWED_HOSTS`, both when the settings are saved and when a call runs. Without the list, or without the key, writes are off and the tool says so.
- A run cut by a restart is marked as interrupted after 30 minutes, and the agent is told so it can check what changed.

## Screening messages before the agent

Every new message from people wakes the board agent for a full turn, even a bare "thanks". Set `agent.triage` and a classifier screens each new message first:

```json
"triage": {
  "enabled": true,
  "classifiers": [
    { "kind": "decisions", "model": "decision-model" },
    { "kind": "chat", "model": "small-model" }
  ],
  "questions": [
    { "name": "thanks", "instructions": "Is the new message only a thank-you, with no question, request or outcome?" },
    { "name": "teamTalk", "instructions": "Is the new message people talking to each other, with nothing asked of the agent?" }
  ],
  "threshold": 0.9
}
```

- `questions` are yes or no questions about the new message. Each one names a case where the agent has nothing to do. The board owns them: Própolis ships none.
- The classifier gets the request (title, stage, requester, owner), its last 8 messages and the new one, and gives each question the probability that the answer is yes. When the highest one reaches `threshold` (default `0.9`), the agent is not called.
- `classifiers` are tried in order; the next one runs only when the one before fails or refuses. Two kinds come built in, both on the same server address:
  - `decisions`: `POST {AGENT_TRIAGE_URL}/decisions` with `{ model, input, questions: [{ type: "predicate", name, instructions }] }`, answered with `{ answers: [{ type: "predicate", name, probability }] }`.
  - `chat`: `POST {AGENT_TRIAGE_URL}/chat/completions` on any OpenAI-compatible API, asked to answer the probabilities as JSON.
  Another kind is one more entry in `CLASSIFIERS` in `src/agents/triage.ts`.
- Without asking anyone, an empty message, a message with files and a message that names the agent (`agent.name` or `agent.slackUsername`) wake it.
- A held message becomes a team note on the request with the question, the probability and the model, so the team can audit it. Nothing goes to the thread.
- It fails open: with no `AGENT_TRIAGE_URL` or `AGENT_TRIAGE_API_KEY`, or when every classifier fails, the agent wakes as it would without triage.

Only new messages are screened. New requests, approval decisions and every other event reach the agent as before. Calibrate `threshold` on real messages before turning it on: the highest probability among messages that need the agent must stay below it.

### Screening channel messages before a request opens

Every top-level message in the board channel opens a request, even an announcement to the channel. Add `intakeQuestions` to the same `agent.triage` and the classifiers screen that message first:

```json
"triage": {
  "enabled": true,
  "classifiers": [{ "kind": "decisions", "model": "decision-model" }],
  "questions": [],
  "intakeQuestions": [
    { "name": "announcement", "instructions": "Is the message a notice to the channel, such as a change in how the team works, with nothing asked of the team?" },
    { "name": "chatter", "instructions": "Is the message people talking to each other, with no request, question or problem for the team?" }
  ]
}
```

- The classifier gets the board name, the author and the message, and gives each intake question the probability that the answer is yes. When the highest one reaches `threshold`, Propolis opens no request and posts nothing in the channel. The server log records the message, the question, the probability and the model (`slack message held by intake triage`).
- A message with files, or that names the agent, opens its request without asking the classifier. Direct messages, e-mail and posts of the bots in `inputs.slackBotUserIds` are never screened.
- It fails open, as the screen for new messages does: with no `AGENT_TRIAGE_URL` or `AGENT_TRIAGE_API_KEY`, or when every classifier fails, the request opens.
- A person whose message was held opens the request with the message shortcut or `/pedido`, or posts again naming the agent.
- `questions` may be empty when the board only wants intake screening, but the triage needs at least one question in one of the two lists.

## Attachments for the agent

A board agent with `agent.model` gets the files people attach in Slack: images, PDFs and every other file, sent inline in the Open Responses call (see `docs/architecture.md`). Própolis downloads them with the bot token of the board's own Slack app, or of the main app, so that app needs the `files:read` scope and must be in the channel.

## Close note in the thread

Set `rules.reopenOnReply` to `true` to open a request again when its requester writes in the thread after it closed without an answer. The request goes back to `doing`, and the auto-close note then tells the requester to reply in the thread instead of opening a new request. A request closed as resolved, canceled or duplicate stays closed.

When a request closes, Própolis tells the Slack thread. Set `rules.closeNoticeInThread` to `false` on a board where the agent already says what happened, so the thread does not get a second message.

Set `rules.approvalsInThread` to `true` to post the approval card of `request_approval` in the request thread, mentioning the owner, instead of sending it by direct message. Only the owner can still decide, and the decided card names who decided. A request without a Slack thread keeps the direct message.

Set `rules.slackNotices` to `false` on a board whose channel should only see the agent: Própolis then posts none of its own messages there. That covers the "request opened" reply, the card for a request opened outside Slack, the auto-close warning and note, the "still needed?" question, the team mention, the close note and the reply to a direct message the board does not take. The rules still run and leave internal notes, and the agent's replies, its live status, the stop button and the change cards still show.

On such a board, set `rules.autoCloseNoteInThread` to `true` to still post the auto-close note, so the requester knows the request closed for lack of an answer. The warning before it stays internal.

## Channels and people in the settings

The board settings list the Slack channels the bot can see (`conversations.list`, cached for five minutes) and search people from the workspace (`users.list`, cached for ten minutes). Names and photos of people the board only knows by Slack id are fetched with `users.info` and stored, at start and whenever the settings show someone without a name.

Bot scopes for this: `channels:read`, `groups:read` for private channels and `users:read`. Without `channels:read` the settings fall back to typing the channel ID.

## Direct messages

With `inputs.slackDirectMessages` on, a direct message to the app becomes a request. When the board also has `inputs.slackChannelId`, the request opens in that channel: Própolis posts the message there with the person's mention, re-uploads the files to the thread, tells the person in the direct message where the request went, and the conversation continues in the channel thread. A reply in the direct message thread goes to the channel thread too. Set `inputs.slackDirectMessagesInChannel` to `false` to keep the request in the direct message. If the app cannot post in the channel, the request stays in the direct message.

Bot scopes for this: `files:read` and `files:write`, on top of the scopes in the app manifest.

## New request from Slack

Two Slack shortcuts open the board form in a modal: title, type, the board's fields and description. Boards with `inputs.form` set to `false` do not show up; with more than one board the modal starts with a board choice and redraws for the chosen board. File fields, lists and [fields of one request type](#a-form-for-one-request-type) stay on the web form.

- Global shortcut, callback ID `propolis_new_request`: opens an empty form.
- Slash command `/pedido`: opens the form of the board whose channel it was typed in (the first board elsewhere), with the command text as title. Declare it on the main app only.
- Message shortcut, callback ID `propolis_new_request_from_message`: fills the title and description from the message and adds its link. The message author becomes the requester.

After the request opens, the person who used the shortcut gets a direct message with the link. With the message shortcut, the same note goes to the message thread when the bot is in that channel.

To turn them on, open the Slack app settings, enable Interactivity (Socket Mode delivers it, no request URL needed), and add both shortcuts with the callback IDs above. Bot scope `commands` is required for shortcuts.

## Form link of a board

`<BASE_URL>/b/<board>/new` opens the web form with that board chosen. The board settings show it next to Form, with a copy button. Someone who is signed out goes back to the same link after signing in.

## A board with its own Slack app

A board can answer through a second Slack app, so people keep writing to the bot they already know. Set `inputs.slackApp` with the names of environment variables. `botTokenEnv` is that app's bot token, used for every post in the board's threads. Then pick who holds the app's Socket Mode connection:

- Própolis itself: set `appTokenEnv` to the app-level token (`xapp-`, scope `connections:write`). Própolis opens one more Socket Mode connection for the board and takes, through that app, the posts and thread replies in the board channel and the direct messages to the app. The main app leaves that channel alone even when it is a member. If the board app cannot connect at startup, the main app keeps serving the board.
- Another service: set `relaySecretEnv` to a shared secret. That service forwards each direct message to `POST /slack/relay/<board id>`, signed with `x-relay-timestamp` and `x-relay-signature: v1=<hex HMAC-SHA256 of "v1:<timestamp>:<body>">`. The body is the Slack event envelope. Requests older than five minutes are refused.

Direct messages to the main app never land on a board with its own app. The board app needs the same bot scopes and message events as the main app, and interactivity on for the nudge buttons it sent before.

To show the board agent at work in the thread and give people a stop button, turn on the agent mode of the Slack app that serves the board (Agents & AI Apps), subscribe it to the `agent_session_stopped` event and reinstall it. Without that, Slack refuses the session calls, so the thread has no stop button; the status line and everything else work as before.

## Phone notices

With `PHONE_NOTICES_URL` and `PHONE_NOTICES_TOKEN_FILE`, Própolis also tells a service that reaches the phone of a person. It sends a `POST` with the token of the file as `Authorization: Bearer`, and reads the file on every notice, so a token renewed on disk needs no restart:

```json
{
  "id": "REQ-12-answered-481",
  "to": ["person@example.com"],
  "title": "Request REQ-12 has an answer",
  "body": "Open it to read the answer.",
  "url": "https://board.example.com/r/REQ-12"
}
```

- **What goes out:** a request gets an owner (the owner hears), the team or the agent answers, a request starts to wait for the answer of the requester, and a request closes (the requester hears). Nobody hears about what they did themselves.
- **Text:** only the request number. The title, the text of the answer and the names stay on the board, because a notice shows on a locked screen.
- **Grouping:** the same rules as the direct messages to the requester. News less than 2 minutes apart send one notice, and more answers in the next 10 minutes do not send another one.
- **Hours:** notices go out on working days, from 8 to 19 in the board time zone, or in `rules.workHours`. What happens outside that time is held until the next working hour. If more than one request is held for a person, one notice links to the list of the person. Held news that the person already acted on is dropped.
- **Board settings:** `rules.notifyOwnerOnAssign: false` silences the notice about a new owner here too. `rules.notifyRequester` only controls the direct message: each person chooses whether to hear on the phone in the service that takes the notices.
- **Failures:** Própolis never waits for the service. It tries again twice when the service is out, with the same `id`, and then only writes a line in the log.

## Work hours, nudge buttons and operators

- `rules.workHours` (`{ "start": 8, "end": 19 }`) is when the board writes to people: nudges, auto-close notices and "still needed?". Without it the window is four hours from `nudgeAtHour`.
- The morning nudge lists each stalled request with a **Resolve** button and, when the rotation has more than one person, a **Pass** button that hands the request to the next person in the rotation. Only the owner or an operator can use them. The Slack app needs interactivity on.
- `rules.operators` (person ids) and `rules.escalateAfterDays`: requests stalled that long also go to the operators in their morning nudge.

## Owner by type

Each request type can name an owner (`types[].ownerId`, a person id). When the board gives a request an owner (on creation, or on handoff and agent failure on a board with an agent), a request of that type goes to its owner. Types without an owner, and requests without a type, use the rotation. When the owner is away (their `awayUntil` in the rotation is in the future) and the board has `rules.escalation`, the request stays without an owner and the group is mentioned in the thread; without `rules.escalation`, the rotation picks someone else. Type owners count as the board team for approvals.

## Call the agent with a mention

On a board with an agent, a Slack message that mentions the bot serving the board (the main app, or the board's own app) always reaches the agent:

- A new post in the board channel opens a request without the intake triage.
- A reply in a request thread wakes the agent without the triage, even from a person in `agent.quietPeople`.
- A reply in a channel thread that is not a request yet opens a request in that thread. The person who mentioned the bot becomes the requester, and the first message of the thread goes into the description. Reading it needs the `channels:history` scope, or `groups:history` in a private channel.

Set `inputs.slackThreadReplies` to `true` to open that request without the mention too. It suits a channel with threads older than the board, whose people come back to them. The reply goes through the intake questions of the triage first, so a thank-you or a chat between people opens nothing. It needs a board with an agent.

## Mention a group in the thread

```json
"rules": { "escalation": { "slackMention": "S0123456789", "afterBusinessDays": 1 } }
```

`slackMention` is a Slack user group id (`S…`) or a person id (`U…`). The board mentions it in the request thread:

- when a request waits on the team for `afterBusinessDays` business days (default 1) without an answer. The wait starts at the handoff on a board with an agent, at creation on a board without one, and again at the first message of the requester after the last team answer. A request waiting on the requester, or whose last message is from the team, does not count. Each wait is mentioned once.
- right away, when the owner of the request type is away.

The mention goes out during work hours and is recorded as a team note.

## A field that wakes the agent

Set `wakesAgent` to `true` on a field to tell the board agent when a person changes it. The agent gets the `request.field_changed` event with the old value, the new value and the person who made the change. A change made by the agent, or through the API, does not wake it. Other fields stay silent.

This gives a board a decision queue: the agent sets a list field to "Waiting for approval", and a person moves it to "Approved" on the board.

```json
{
  "key": "change_queue",
  "label": "Change queue",
  "kind": "select",
  "groupable": true,
  "wakesAgent": true,
  "options": [
    { "value": "waiting", "label": "Waiting for approval" },
    { "value": "approved", "label": "Approved" },
    { "value": "declined", "label": "Declined" }
  ]
}
```

Anyone who can open the board can change a field. When only some people may decide, name them in the instructions of the agent, which sees the id of the person.

## A form for one request type

By default a field shows for every request type. Three settings give a type its own form. Set them on the Configure screen, in **Request types** and **Fields**, or through the API.

```json
{
  "types": [
    {
      "key": "guest_access",
      "label": "Guest access",
      "color": "#4C956C",
      "fixedTitle": "Guest access: {requester}",
      "note": "The team tells you when the access is ready.",
      "hideDescription": true
    },
    { "key": "question", "label": "Question", "color": "#6E8FA8" }
  ],
  "fields": [
    {
      "key": "action",
      "label": "What to do",
      "kind": "select",
      "required": true,
      "types": ["guest_access"],
      "options": [
        { "value": "add", "label": "Give access" },
        { "value": "remove", "label": "Remove access" }
      ]
    },
    {
      "key": "guests",
      "label": "Guests",
      "kind": "list",
      "required": true,
      "types": ["guest_access"],
      "when": { "field": "action", "values": ["add"] },
      "list": {
        "itemLabel": "Guest",
        "min": 1,
        "max": 5,
        "columns": [
          { "key": "name", "label": "Full name", "kind": "text", "required": true },
          { "key": "email", "label": "Email", "kind": "email", "required": true }
        ]
      }
    }
  ]
}
```

- `types` on a field names the request types that show it. Without `types`, the field shows for all of them.
- `when` shows a field only after a choice in a select field of the same board. That select field cannot have a `when` of its own.
- A field that does not show is never required, and the API refuses a value for it.
- `fixedTitle` replaces the title that people write. `{requester}` becomes the name of who opened the request.
- `note` is a sentence above the button of the form. `hideDescription` leaves out the description and the images.

A field of kind `list` holds up to 20 items with the same columns: `text`, `email` or `select`. On the request each item is a row, with a button that copies one row or all of them to a spreadsheet. The value is a JSON array of objects, sent as text:

```json
{ "fields": { "guests": "[{\"name\":\"Ana Silva\",\"email\":\"ana@example.com\"}]" } }
```

A select column can have a `guide`: a second column that tells the board team what to do with each answer.

```json
{
  "key": "size",
  "label": "Group size",
  "kind": "select",
  "options": [
    { "value": "small", "label": "Up to 10" },
    { "value": "large", "label": "More than 10" }
  ],
  "guide": { "label": "Suggested room", "values": { "small": "Room A", "large": "Auditorium" } }
}
```

The guide shows only to who attends the board, on the request page and in the copied rows. The requester does not get it from the API, and it never goes to Slack.

**Slack and lists.** The request card in Slack shows how many items a list has, never what is in them. The form that opens inside Slack has no list, no field with `types` and no field with `when`. It leaves out the request types that require one of them, so people open those on the board. To keep personal data out of Slack, use a list for it with `fixedTitle` and `hideDescription`: the title and the description do go to the direct message of the owner. The text of a reply also goes there when `notifyOwnerOnReply` is on, except on a restricted board, where that message has only who replied and the link.

An intake token cannot fill a list field.

## A field that points to a record of another system

A field of kind `record` holds the official name of something that lives in another system, such as a customer in a CRM. People search it by name on the board, and the agent searches it with the `find_records` tool. Própolis keeps no copy of the other system.

```json
{
  "fields": [
    {
      "key": "customer",
      "label": "Customer",
      "kind": "record",
      "source": {
        "url": "https://crm.example.com/internal/customers",
        "tokenEnv": "PROPOLIS_RECORDS_CRM_TOKEN",
        "idField": "customer_id",
        "fill": { "account_manager": "manager" }
      }
    },
    { "key": "customer_id", "label": "Customer code", "kind": "text" },
    { "key": "manager", "label": "Account manager", "kind": "text" }
  ]
}
```

- `url` receives `GET <url>?q=<text>` with `Authorization: Bearer <token>`. The address follows the same rules as the [agent endpoint](#agent-endpoint), `AGENT_ALLOWED_HOSTS` included.
- `idField` names the field that keeps the id of the record. Two requests are about the same record when the id is the same.
- `fill` copies properties of the record to other fields of the request, as `property: field`.

The other system answers with up to 10 records, the best match first. It should also accept an id as `q`:

```json
{
  "records": [
    {
      "id": "c-102",
      "label": "Example Ltd - Springfield",
      "hint": "Example Group",
      "properties": { "account_manager": "Ana Silva", "tier": "gold" }
    }
  ]
}
```

`label` is the official name and goes to the field. `hint` helps a person tell two records apart. The agent sees every property, copied or not.

A person can also type a name that is not in the other system. When the name changes by hand, the id and the copied fields are cleared.

## Reminders from a date field

A field of kind `date` holds a day as `YYYY-MM-DD`, in the board time zone. `rules.reminders` wakes the board agent around that day:

```json
"fields": [{ "key": "visit_date", "label": "Visit date", "kind": "date" }],
"rules": {
  "timeZone": "America/Sao_Paulo",
  "reminders": [
    { "key": "confirm", "name": "Confirm the visit", "field": "visit_date", "days": -3, "instructions": "Ask the requester to confirm the visit." },
    { "key": "note", "name": "Visit note", "field": "visit_date", "days": 1, "atHour": 10, "stages": ["doing"], "instructions": "If the request has no note yet, remind the owner." }
  ]
}
```

- `days` counts from the date: negative before it, positive after it. `atHour` is the hour of the day, default 9.
- A reminder that falls on a weekend moves to the Friday before when `days` is negative, and to the Monday after otherwise.
- `stages` limits the reminder to requests in those stages. A closed request is never reminded.
- Each reminder runs once per request and date. A new date on the request arms it again.
- A late reminder still runs: before the date, until the day before it; after the date, for 7 days. This covers a request opened close to its date.
- The agent gets the `request.reminder_due` event with the name, the date and the `instructions`. The request keeps an internal note, and Propolis posts nothing in Slack by itself. A board without an enabled agent has no reminders.
- Rules run on business days during the work hours of the board, so `atHour` must be inside them.

## E-mail sent to the board channel

A Slack channel can get its own e-mail address (channel details, Integrations, Send emails to this channel). Every e-mail that arrives in a board channel opens a request: the subject (without `Re:`, `Fwd:` and similar prefixes) is the title, the sender becomes the requester by e-mail address, and the description says the request came by e-mail and that the sender does not see the thread. No board setting is needed. To bring a shared mailbox in, forward it to the channel address.

## Intake from other systems

A board can take requests from another system, such as a help desk or a CRM, without that system learning the Própolis API. Each entry in `settings.intakes` is one caller:

```json
{
  "key": "support",
  "name": "Support desk",
  "tokenEnv": "PROPOLIS_INTAKE_SUPPORT_TOKEN",
  "path": "/legacy/requests",
  "reference": "ticket",
  "title": "problem",
  "note": "Opened by the support desk from a customer ticket. It follows this thread and passes the answer to the customer.",
  "required": ["product"],
  "fields": { "product": "product", "customer": "customer" },
  "labels": { "problem": "Problem", "product": "Product", "customer": "Customer", "ticket": "Ticket" }
}
```

| Key         | What it does                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `key`       | Address segment: the caller posts to `POST /api/intake/{boardId}/{key}`.                                                                                                                   |
| `name`      | The requester shown on the board and in Slack.                                                                                                                                             |
| `tokenEnv`  | Environment variable with the caller's bearer token. A token issued for the board (or for every board) in the board settings also works.                                                   |
| `path`      | Optional extra address that takes the same posts, so a caller that already posts somewhere keeps its address. Paths under `/api`, `/auth`, `/mcp`, `/webhooks`, `/slack` and `/assets` are reserved. |
| `reference` | Body key with the caller's own id. Posting the same id again returns the request already open instead of a new one.                                                                        |
| `title`     | Body key whose first line becomes the request title.                                                                                                                                       |
| `note`      | Text that opens the description, for the people and agents who read the request.                                                                                                           |
| `type`      | Optional request type for every request from this caller.                                                                                                                                  |
| `required`  | Body keys that must have a value. `title` and `reference` are always required.                                                                                                             |
| `fields`    | Board field key to body key. A select field takes the option value or label, ignoring case and accents.                                                                                    |
| `labels`    | Body key to the label used in the description and in Slack. Keys without a label show as they are.                                                                                         |

The body is a flat JSON object. Values are text, numbers or lists of text (at most 20 items, 4000 characters each, 40 keys, 64 KB). Every key goes to the description, in the order sent.

When the board has a Slack channel, the request opens there as a new thread, and the response says where:

```
POST /api/intake/tech/support
Authorization: Bearer <token>
{ "problem": "Export does nothing", "product": "web", "customer": "Example School", "ticket": "48213" }
-> 201 { "created": true, "id": "REQ-12", "url": "https://board.example.com/r/REQ-12", "channel": "C0123456789", "ts": "1700000000.000100" }
```

- `200` with `created: false`: the reference was already open; the body is the existing request.
- `400 { "error": "invalid_body", "fields": [{ "field": "product", "error": "must be one of: web, mobile" }] }`: nothing was created.
- `401`: missing or wrong token. `404`: unknown board, intake or path. `502`: the Slack channel did not take the post, and nothing was created, so the caller can retry.

## Notices to the team

- The rotation gives a new request an owner as soon as it is created, unless the board has an enabled agent. On a board with an agent, the request stays without an owner while the agent works on it, and the rotation picks the owner only when the agent hands it to a person (`handoff_request`) or fails to answer. The person hears about it at that moment, not before.
- When a request gets an owner (from the rotation, the board, the API or an agent), the owner gets a direct message with the title, who asked, a short summary and links to the board and the Slack thread. Nobody is told when they take a request themselves. Set `rules.notifyOwnerOnAssign` to `false` to turn it off.
- Set `rules.notifyRequester` to `true` to tell the requester by direct message when the team or the agent answers, and when the request closes. The message has only the request number and the link, never the title or the text of the answer. It is off by default. An answer and a closing less than 2 minutes apart send one message. More answers in the next 10 minutes do not send another one, unless the requester replies in between. Nobody is told about what they did themselves.
- When a request is handed off to engineering, the owner gets a direct message with the diagnosis. That direct message replaces the "you have" message when the rotation picked the owner because of the handoff. Própolis never posts handoffs in a team channel.
- Set `rules.handoffDigestAtHour` (0 to 23, in the board time zone) to send handoffs in one direct message a day instead of one message each. On working days, from that hour on, each owner gets one list of the open requests handed off since the last list. A request that waits on the requester, or that the owner already acted on after the handoff, stays out. Approval cards still arrive at once.
- When the board agent fails to answer (the webhook fails after its retries, or the agent reports `answer.failed`), Própolis tells the owner by direct message, taking the next rotation person when the request has no owner. The same request is reported at most once an hour.
