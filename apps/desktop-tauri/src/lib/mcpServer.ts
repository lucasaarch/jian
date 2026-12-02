import type { ConnectorScopeView } from '@jian/protocol';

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
