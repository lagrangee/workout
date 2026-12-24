# Workout Agent MCP setup

The local MCP bridge reads a local configuration file from the user's home
directory. Credentials never belong in the repository, a Codex conversation,
or command-line arguments.

## Create the local configuration

The Worker must already be deployed with migration
`0005_agent_token_lookup.sql`, `AGENT_TOKEN_SECRET`, and an Agent Token created
through the authenticated Workout application. In Settings → Agent access,
create a separate named Token for each agent and select read-only or read/write.
Keep the legacy Token for existing clients until they are deliberately switched.
Grant read/write only when the agent needs to modify plans or publish projections.

```bash
mkdir -p "$HOME/.config/workout-agent"
umask 077
touch "$HOME/.config/workout-agent/agent.env"
chmod 600 "$HOME/.config/workout-agent/agent.env"
"${EDITOR:-vi}" "$HOME/.config/workout-agent/agent.env"
```

The first two keys are required. `WORKOUT_ARCHIVE_DIR` is optional and points
to an existing private Training Archive when local archive tools are needed:

```text
WORKOUT_AGENT_API_ORIGIN=https://workout.example.com
WORKOUT_AGENT_TOKEN=<token-created-in-the-authenticated-app>
WORKOUT_ARCHIVE_DIR=/absolute/path/to/private/archive
```

Omit `WORKOUT_ARCHIVE_DIR` when the bridge should expose only the remote Agent
API tools. When it is configured, `workout_save_plan_local` can implement
`/workout plan2local` by reading the live Plan and writing the verified local
projection.

`mcp/launch.mjs` rejects files that are not owner-only, unknown or duplicate
keys, and missing required values without printing the credential.

## Register the bridge

From the repository root:

```bash
codex mcp add workout \
  --env WORKOUT_AGENT_CONFIG_FILE="$HOME/.config/workout-agent/agent.env" \
  -- node "$PWD/mcp/launch.mjs"
```

Use `codex mcp get workout` and `codex mcp list` to inspect registration. Start
a new client process after changing the configuration; an existing process does
not hot-reload MCP configuration.

## Verify and maintain access

Start with read-only overview, plan, schedule, Session, progress, and exercise
history calls, followed by a non-mutating Plan Update preview. Applying a real
Plan requires a complete preview and a separate Athlete confirmation.

Create a replacement named Token, update only the owner-readable local file,
start a new client process and verify it before revoking the old Token. A legacy
Token can still be rotated independently. A revoked token returns
`agent_unauthorized`; transport and authorization errors must never echo the
token. Keep real smoke-test results outside the repository.


## Remote MCP

Configure a third-party remote MCP client with the existing Workout origin
plus `/mcp`, transport Streamable HTTP, and a private `Authorization: Bearer`
header containing that client's named Agent Token. No secret is accepted in
URLs. Use the client's supported credential manager and never paste real
Tokens into conversations. Verify `tools/list` and a bounded read first.
For a write, use the existing preview/confirmation/readback flow. Token
revocation takes effect independently; the original local client continues
working unless its own Token is revoked.

## Cloud adapter

The transport-independent `mcp/bridge.mjs` exports `WorkoutApiClient` and
`McpBridge` without Node filesystem dependencies. A hosted adapter can create
`new WorkoutApiClient({ origin, token, includeLocalArchive: false })` to
expose the same typed read and plan update operations without the local archive
writer. Keep the Token in server-side secret storage and preserve upstream scope
checks. The Node CLI injects the local plan writer as before. Do not expose the
server's credential in client code, logs, generated responses, or tool results.
