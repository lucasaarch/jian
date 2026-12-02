import type {
  AgentMcpServerView,
  AgentSummary,
  ConnectorAccountView,
  McpServerView,
} from '@jian/protocol';
import { mira } from './settings';

export const theo: AgentSummary = { ...mira, id: 'agent-synthetic-2', name: 'Theo' };

export const server = (extra: Partial<ConnectorAccountView> = {}): ConnectorAccountView => ({
  id: 'account-docs',
  plugin: 'mcp',
  kind: 'mcp-http',
  name: 'Docs',
  scope: { type: 'shared' },
  overrides: [],
  createdBy: 'owner-synthetic',
  canManage: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});

/** A server as one agent has it: on, with every tool, unless said. */
export const agentServer = (extra: Partial<AgentMcpServerView> = {}): AgentMcpServerView => ({
  ...server(),
  enabled: true,
  tools: null,
  replacedBy: null,
  ...extra,
});

/** A server as the Settings page lists it: how it is reached, and whether it works. */
export const mcpServer = (extra: Partial<McpServerView> = {}): McpServerView => ({
  ...server(),
  transport: 'http',
  url: 'https://mcp.example.com/mcp',
  command: null,
  args: [],
  auth: 'headers',
  headers: ['Authorization'],
  env: [],
  oauthClientId: null,
  status: 'connected',
  toolCount: 3,
  problem: null,
  ...extra,
});

/** The servers of the workspace: one that works, one that does not. */
export const workspaceServers = (): McpServerView[] => [
  mcpServer(),
  mcpServer({
    id: 'account-tracker',
    name: 'Tracker',
    status: 'failed',
    toolCount: null,
    problem: 'could not reach the MCP server: connection refused',
  }),
];

/**
 * What Mira gets: Docs is on, Tracker is off, Search has two tools chosen, and Wiki of the
 * workspace is not used because Mira has a Wiki of its own.
 */
export const miraServers = (): AgentMcpServerView[] => [
  agentServer(),
  agentServer({ id: 'account-tracker', name: 'Tracker', enabled: false }),
  agentServer({ id: 'account-search', name: 'Search', tools: ['lookup', 'summarize'] }),
  agentServer({ id: 'account-wiki', name: 'Wiki', replacedBy: 'account-wiki-mira' }),
  agentServer({
    id: 'account-wiki-mira',
    name: 'Wiki',
    scope: { type: 'agents', agents: [mira.id] },
    overrides: ['account-wiki'],
  }),
  agentServer({
    id: 'account-notes-mira',
    name: 'Notes',
    scope: { type: 'agents', agents: [mira.id] },
  }),
];

/** What a server offers, for choosing among. */
export const offeredTools = [
  { name: 'lookup', description: 'Finds pages that match a few words.' },
  { name: 'summarize', description: 'Reads a page and says what it holds in a short text.' },
  { name: 'write', description: 'Changes a page. It cannot be undone from here.' },
];

/** A server with a great many tools, to try the search and the bounded list. */
export const manyTools = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `tool_${String(index + 1).padStart(3, '0')}`,
    description: index % 5 === 0 ? 'Finds records that match a few words.' : 'Changes one record.',
  }));
