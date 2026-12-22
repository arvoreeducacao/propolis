# Propolis

An open request board for teams and AI agents. Every request enters in one place, moves between team boards and gets closed. Slack works in both directions: a message in a channel or a direct message becomes a request, and what people write on the board goes back to the Slack thread under their own name.

Propolis does not run agents. Any agent can join a board through two standard pieces:

- **Webhooks out:** Propolis posts each request event to the agent's endpoint.
- **MCP in:** the agent reads and changes requests through the Propolis MCP server, with its own token.

## Concepts

- **Board:** one per team, with its own prefix (`REQ-12`), request types, custom fields, rotation and rules.
- **Restricted board:** a board can name its members. Only they see every request on it; anyone else opens a request and sees only their own.
- **Stages:** every board has the same five stages: new, investigating, doing, waiting for the requester, done. A board can give them its own names and order.
- **Fields:** each board defines its own fields. A select field can group the board into swimlanes. A field can belong to some request types only, and a list field takes several people or items in one request.
- **Initiatives:** a period of planned work, split into weeks. Each initiative has streams, tasks with an owner and a week, milestones, and links from tasks to requests on any board. See `docs/initiatives.md`.
- **Rules:** a morning nudge for stalled requests, a notice to the owner when the requester replies, auto-close when the requester goes quiet (as resolved when the fix was sent for validation, as unanswered otherwise, and opened again when the requester replies if the board asks for it), and a "still needed?" question for old requests without an owner.

## Run

```bash
pnpm install
pnpm build
BOOTSTRAP_FILE=examples/boards.json pnpm start
```

Configuration lives in environment variables. See `docs/configuration.md`.

Data lives in a SQLite file by default. Set `DATABASE_URL` to a `postgres://` address to use PostgreSQL instead; `pnpm run db:copy-to-postgres` moves an existing SQLite file into it.

## Test

```bash
pnpm test
TEST_DATABASE_URL=postgres://user:password@localhost:5432/propolis_test pnpm test
```

The second run uses PostgreSQL: each test file gets its own schema in that database and drops it at the end.

## Import

Import a JSON export (schemaVersion 1) into an existing board. The command is idempotent and prints counts it verifies against the file:

```bash
pnpm run import -- --file export.json --board tech --prefix REQ-
```

Initiatives come from another JSON file (schemaVersion 1, described in `docs/initiatives.md`). The command skips initiatives that already exist and verifies the counts:

```bash
pnpm run import:initiatives -- --file initiatives.json
```

## License

MIT
