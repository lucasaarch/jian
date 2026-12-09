# Official Composio Connect Implementation

The initial Project API Key/Tool Router implementation was replaced. Composio is now an official
profile of `jian-plugin-mcp`, connected to the fixed `https://connect.composio.dev/mcp` endpoint
through OAuth Dynamic Client Registration.

## Implementation notes

- Reuse the generic MCP OAuth callback, token vault, catalog, and Streamable HTTP call path.
- Force the Composio endpoint in the plugin's connect flow; do not accept arbitrary hosts, headers,
  or Project API Keys for this profile.
- Keep the seven Composio meta-tool names and descriptions as detail-page display metadata only.
  Runtime tools and schemas are read from Composio's MCP catalog.
- Provide Composio-specific operational guidance as an official plugin skill and show the endpoint
  in the `MCPs` section of the detail page.
- Recognize the old `token` account kind as a Project API Key connection. It cannot be migrated to
  OAuth; the owner connects Composio again and can disconnect the legacy account.

See `docs/superpowers/specs/2026-12-07-official-composio-plugin-design.md` for the product contract.
