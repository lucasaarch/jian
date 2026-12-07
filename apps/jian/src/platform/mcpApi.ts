import type {
  ConnectorAccountView,
  ConnectorScopeView,
  ConnectStartedView,
  PluginAccountsList,
} from '@jian/protocol';
import type {
  CreateMcpServerRequest,
  McpServerView,
  UpdateMcpServerRequest,
} from '../lib/mcpServer';
import { mcpServerOf } from '../lib/mcpServer';
import { request } from './gatewayApi';

/** The plugin an MCP server is an account of. */
const PLUGIN = 'mcp';

const account = (id: string) => `/v1/connector-accounts/${encodeURIComponent(id)}`;
const server = (id: string) => `/v1/plugins/${PLUGIN}/accounts/${encodeURIComponent(id)}`;

/** Every MCP server the caller sees, with whether each works. Fresh servers answer `checking`. */
export async function listMcpServers(gatewayUrl: string): Promise<McpServerView[]> {
  const list = await request<PluginAccountsList>(gatewayUrl, `/v1/plugins/${PLUGIN}/accounts`);
  return list.items.map(mcpServerOf);
}

/** The gateway tries the server before it keeps it, and says why when it will not. */
export const createMcpServer = (
  gatewayUrl: string,
  made: CreateMcpServerRequest,
): Promise<ConnectorAccountView> => {
  const { name, scope, ...settings } = made;
  return request(gatewayUrl, `/v1/plugins/${PLUGIN}/accounts`, {
    method: 'POST',
    body: JSON.stringify({ name, scope, settings }),
  });
};

/** Tried like an addition: a change the server does not answer to is refused and not kept. */
export const updateMcpServer = async (
  gatewayUrl: string,
  id: string,
  change: UpdateMcpServerRequest,
): Promise<McpServerView> => {
  const { name, ...settings } = change;
  return mcpServerOf(
    await request(gatewayUrl, server(id), {
      method: 'PUT',
      body: JSON.stringify({ name, settings }),
    }),
  );
};

export const deleteMcpServer = (gatewayUrl: string, id: string): Promise<null> =>
  request(gatewayUrl, account(id), { method: 'DELETE' });

/**
 * Starts signing in to an OAuth server through the generic connect route: a new one by its
 * address, or one that exists by its id (to sign in again). The answer has the address to open,
 * where the person approves, and the reference to follow it by (`connectStatus`): the
 * authorization server sends the person back to the gateway's own page, which finishes it.
 */
export const startMcpLogin = (
  gatewayUrl: string,
  start: {
    name: string;
    /** Who reaches the account once it is made; `null` is every agent. */
    scope: ConnectorScopeView | null;
    settings: { url: string; transport: 'http'; oauthClientId?: string } | { accountId: string };
  },
): Promise<ConnectStartedView> =>
  request(gatewayUrl, `/v1/plugins/${PLUGIN}/connect`, {
    method: 'POST',
    body: JSON.stringify({ name: start.name, scope: start.scope, settings: start.settings }),
  });
