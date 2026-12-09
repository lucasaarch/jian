# Official Composio Connect

## Intent

Offer Composio as one official remote MCP connection. A person signs in through Composio's OAuth
flow; Jian does not ask for a Composio Project API Key or for the credentials of any connected app.

## Product contract

- Endpoint: `https://connect.composio.dev/mcp`.
- Transport and authorization: Streamable HTTP with OAuth Dynamic Client Registration.
- The Composio Connect MCP exposes seven meta-tools for searching toolkits, reading schemas,
  executing app actions, managing OAuth connections, waiting for authorization, and remote bulk
  processing.
- The owner authorizes individual apps on demand through Composio. That access persists across
  runs according to Composio's account connection.

## Architecture

Use the generic MCP transport and OAuth implementation from `jian-plugin-mcp`, with a fixed
`composio` profile. The profile has a fixed HTTPS URL, browser sign-in, a Composio-specific skill,
and the seven documented tool names for the detail page. Actual runtime tool names, schemas,
annotations, and calls come from Composio's live MCP catalog.

The profile accepts no user-provided URL, headers, or API key. OAuth tokens are held in Jian's
vault by the generic MCP plugin. The generic MCP profile remains available for other servers.

## UI

- Keep Composio in the official plugin catalog and its Automation category.
- Show its endpoint and OAuth mode under `MCPs`, not `Applications`.
- Show actionable Composio request examples and its Composio Connect skill.
- Marketplace plugins continue to show their declared servers under `MCPs`.
- A previous Project API Key connection is a legacy account. Do not attempt to reuse it as an
  OAuth MCP account; let the owner connect with OAuth and disconnect the legacy account.

## Safety and failure behavior

- Only the fixed Composio endpoint is used when a new Composio connection starts.
- Tool schemas are obtained from the live MCP catalog; the static detail-page descriptions are
  display metadata only.
- Keep OAuth tokens in the existing MCP vault path. Never log tokens, authorization URLs, or
  provider data.
- Use Composio's schemas before executing actions, wait for the owner to authorize apps, and check
  the result before repeating an ambiguous write.

## References

- [Composio Connect](https://docs.composio.dev/docs/composio-connect)
- [Available Composio MCP tools](https://docs.composio.dev/docs/composio-connect)
