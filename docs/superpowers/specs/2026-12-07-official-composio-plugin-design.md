# Official Composio Plugin

## Intent

Make Composio's connected application tools available to Jian agents through one official,
workspace-level plugin. Composio remains the service that authenticates provider accounts and
routes their tools; Jian stores only the Composio project API key.

## Goals

- Register a native `composio` plugin in every Jian gateway edition.
- Use Composio's current session-based Tool Router/MCP flow, not its deprecated standalone MCP
  server flow.
- Store the project API key in Jian's account vault and never in account settings, logs, errors,
  or tool output.
- Generate an opaque Composio user identity once when the Jian installation's Composio account is
  created and persist it in account config so the trusted owner gets isolated connected accounts
  across runs and gateway restarts.
- Discover and execute the tools made available by the Composio session, including its app
  connection flow.
- Keep dynamic tool catalogs bounded, refreshable, and safe to use across concurrent runs.

## Non-goals

- Jian does not own provider OAuth credentials managed by Composio.
- Jian does not proxy or store provider access tokens.
- No separate Jian connector is added for every app in Composio's catalog.
- No background triggers, webhooks, or action approval UI beyond the existing tool semantics.

## Architecture

Implement `jian-plugin-composio` as a native Rust plugin registered by `jian-server-bin`. The
owner connects one Composio project API key. The plugin creates a Composio Tool Router session for
the installation's stable owner identity, reads its hosted MCP endpoint and headers, and uses
Jian's host HTTP API for MCP initialization, tool listing, and tool calls. The session's exposed
tools are the source of truth for the runtime catalog; schemas and names are not hard-coded.

## Account and security model

- One Composio account per Jian installation, named by the owner. Recreating the account after
  disconnect starts a fresh Composio identity; the owner can reconnect providers in Composio.
- The Composio API key is a vault secret. Account config contains only the stable generated
  Composio user identifier and non-secret session configuration.
- Session identity must not depend on an agent ID, so all workspace agents share the same
  Composio connected accounts, subject to Jian's existing per-agent plugin/tool disable settings.
- The session URL returned by Composio is accepted only on an allowlisted Composio HTTPS origin;
  validate redirects before sending the project API key.
- Do not log request headers, session URLs containing credentials, raw auth responses, or provider
  tool outputs that contain secrets beyond normal tool response handling.
- HTTPS only; use the host's outbound HTTP policy.

## Behavior

- Connecting validates the Composio key by creating a session and discovering its MCP tools before
  saving the account.
- `prepare` refreshes a stale catalog and marks a failed account unavailable for that run with a
  redacted, actionable diagnostic.
- Tool names, schemas, descriptions, and read-only status are adapted from Composio's session
  catalog. Unknown or malformed schemas are omitted rather than exposed unsafely.
- Tool calls use the same hosted session and return the provider's structured result as bounded
  JSON/text. Errors contain no credentials.
- Session/catalog state is keyed by Jian account ID; concurrent refreshes for one account share a
  single refresh operation.

## Open implementation calls

- Use Composio's hosted MCP session API directly over Jian HTTP; do not add a Composio SDK or
  external executable.
- Generate a cryptographically random opaque user identity when the Composio account is created;
  retain it when the API key is edited. Do not send a raw Jian tenant or agent identifier to
  Composio. A disconnect/recreate starts a fresh identity.
- A session exposing an unexpectedly large tool catalog must be paged/bounded instead of making
  the plugin unavailable.

## Success criteria

- An owner can connect a Composio key and sees available Composio tools in a run.
- A tool call reaches only the session belonging to that Jian account.
- Reconnects and simultaneous runs do not mix sessions or leak credentials.
- Composio downtime or malformed tools does not prevent the rest of the agent run.

## References

- [Composio Sessions via MCP](https://docs.composio.dev/docs/sessions-via-mcp)
- [Composio session overview](https://docs.composio.dev/docs/sessions)
- [Composio API authentication](https://docs.composio.dev/reference/authenticating-to-composio)
