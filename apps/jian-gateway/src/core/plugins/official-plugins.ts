/** Only providers with documented, operator-supplied MCP bearer credentials are listed.
 * OAuth-only providers require their own connection flow, not just a catalog entry. */
export const officialPlugins = [
  {
    id: 'github',
    name: 'GitHub',
    category: 'Developer Tools',
    description: 'Access repositories, issues, and pull requests through GitHub’s MCP server.',
    tokenLabel: 'Personal access token',
    documentation: 'https://github.com/github/github-mcp-server#remote-github-mcp-server',
    endpoint: 'https://api.githubcopilot.com/mcp/',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'Productivity',
    description: 'Read issues, projects, and teams through Linear’s read-only MCP server.',
    tokenLabel: 'Linear API key or access token',
    documentation: 'https://linear.app/docs/mcp',
    endpoint: 'https://mcp.linear.app/mcp/readonly',
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    category: 'Productivity',
    description: 'Access Jira and Confluence through the Atlassian Rovo MCP server.',
    tokenLabel: 'Service account API key',
    documentation:
      'https://developer.atlassian.com/cloud/rovo-mcp/guides/configuring-authentication-via-api-token/',
    endpoint: 'https://mcp.atlassian.com/v2/mcp',
  },
] as const;

export type OfficialPluginId = (typeof officialPlugins)[number]['id'];

export function officialMcpConnection(id: OfficialPluginId, bearerToken: string, name?: string) {
  const plugin = officialPlugins.find((item) => item.id === id);
  if (!plugin) throw new Error('Unknown official plugin.');
  return { name: name ?? id, url: plugin.endpoint, bearerToken, officialPlugin: id };
}
