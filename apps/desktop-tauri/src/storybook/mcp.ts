import type { AgentSummary, ConnectorAccountView } from '@jian/protocol';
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

/** The workspace's Docs, and a Docs of Mira's that is used in its place. */
export const withReplacement = (): ConnectorAccountView[] => [
  server(),
  server({ id: 'account-tracker', name: 'Tracker' }),
  server({
    id: 'account-docs-mira',
    name: 'Docs',
    scope: { type: 'agents', agents: [mira.id] },
    overrides: ['account-docs'],
  }),
];
