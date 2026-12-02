import type { ConnectorScopeView, PluginAccountView } from '@jian/protocol';

/** What a person types to add an MCP server: the settings the `mcp` plugin reads, with the name and scope. */
export interface CreateMcpServerRequest {
  name: string;
  transport: 'http' | 'stdio';
  scope?: ConnectorScopeView | null;
  url?: string | null;
  headers?: Record<string, string>;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * What a person types to change one: everything written out, except that a header or variable
 * whose value is `null` keeps the value it has; one left out is removed.
 */
export interface UpdateMcpServerRequest {
  name: string;
  url: string | null;
  headers: Record<string, string | null>;
  command: string | null;
  args: string[];
  env: Record<string, string | null>;
  oauth: boolean;
  oauthClientId: string | null;
}

/** How a server is reached, as the `mcp` plugin describes it: names of credentials, never values. */
export interface McpDetails {
  transport: 'http' | 'stdio';
  auth: 'none' | 'headers' | 'oauth';
  url: string | null;
  command: string | null;
  args: string[];
  headers: string[];
  env: string[];
  oauthClientId: string | null;
}

/** An MCP server as the settings list shows it: the account, how it is reached and whether it works. */
export type McpServerView = Omit<PluginAccountView, 'details'> & McpDetails;

/** The plugin's own description of the account, read as an MCP server's. */
export const mcpServerOf = (view: PluginAccountView): McpServerView => {
  const { details, ...rest } = view;
  return { ...rest, ...(details as McpDetails) };
};
