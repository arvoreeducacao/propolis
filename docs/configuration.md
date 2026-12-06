# Configuration

Própolis reads its configuration from environment variables.

| Variable                                                  | Required           | What it does                                                                                     |
| --------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------ |
| `BASE_URL`                                                | yes                | Public address of the board, used for sign-in callbacks and links.                               |
| `SESSION_SECRET`                                          | yes                | Signs session and sign-in state cookies.                                                         |
| `PORT`                                                    | no                 | HTTP port, default `3000`.                                                                       |
| `DATA_DIR`                                                | no                 | Folder of the SQLite database.                                                                   |
| `LOCALE`                                                  | no                 | `en` or `pt-BR` for messages sent to Slack.                                                      |
| `BOOTSTRAP_FILE`                                          | no                 | JSON file with the boards to create or update at start. See `examples/boards.json`.              |
| `AUTH_PROVIDERS`                                          | no                 | Comma list of sign-in providers to offer: `slack`, `google`. Default: every configured provider. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                | for Google sign-in | OAuth client. Redirect URI: `<BASE_URL>/auth/google/callback`.                                   |
| `GOOGLE_ALLOWED_DOMAINS`                                  | for Google sign-in | Comma list of e-mail domains allowed to sign in.                                                 |
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`                      | for Slack          | Bot token and Socket Mode app token.                                                             |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_TEAM_ID` | for Slack sign-in  | OAuth app for signing in with Slack.                                                             |
| `MCP_SERVICE_TOKENS` | no | Comma list of shared tokens for `/mcp`. With one, the header `X-Propolis-Actor-Email` says which person acts. |
| `AGENT_SIGNATURE_HEADER_PREFIX`                           | no                 | Header prefix agents use to sign webhooks, default `x-agent`.                                    |

## Google sign-in linked to Slack

With `AUTH_PROVIDERS=google` and a Slack bot, a person signs in with Google and Própolis finds their Slack user by e-mail (`users.lookupByEmail`). They become the same person who writes in the Slack channel, so their requests, mentions and direct messages match. What they write on the board goes to the Slack thread through the bot, with their name and photo.

Bot scopes for this: `users:read.email` and `chat:write.customize`, on top of the scopes in the app manifest.
