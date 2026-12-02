import type { AgentMcpServerView, AgentSummary, ConnectorAccountView } from '@jian/protocol';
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

/** The servers of the workspace, as the Settings page lists them. */
export const workspaceServers = (): ConnectorAccountView[] => [
  server(),
  server({ id: 'account-tracker', name: 'Tracker' }),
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
