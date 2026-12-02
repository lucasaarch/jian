import type {
  ConnectorAccountsPage,
  ConnectorAccountView,
  CreateMcpServerRequest,
  McpLoginStart,
  UpdateConnectorAccountRequest,
} from '@jian/protocol';
import { request } from './gatewayApi';

/** The plugin an MCP server is an account of. */
const PLUGIN = 'mcp';

const account = (id: string) => `/v1/connector-accounts/${encodeURIComponent(id)}`;
const server = (id: string) => `/v1/mcp-servers/${encodeURIComponent(id)}`;

/** Every MCP server the caller sees: a page of accounts holds other plugins' too. */
export async function listMcpServers(gatewayUrl: string): Promise<ConnectorAccountView[]> {
  const servers: ConnectorAccountView[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page: ConnectorAccountsPage = await request(
      gatewayUrl,
      `/v1/connector-accounts?${query}`,
    );
    servers.push(...page.items.filter((one) => one.plugin === PLUGIN));
    cursor = page.nextCursor;
  } while (cursor);
  return servers;
}

/** The gateway tries the server before it keeps it, and says why when it will not. */
export const createMcpServer = (
  gatewayUrl: string,
  made: CreateMcpServerRequest,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, '/v1/mcp-servers', { method: 'POST', body: JSON.stringify(made) });

export const updateMcpServer = (
  gatewayUrl: string,
  id: string,
  change: UpdateConnectorAccountRequest,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, account(id), { method: 'PATCH', body: JSON.stringify(change) });

export const deleteMcpServer = (gatewayUrl: string, id: string): Promise<null> =>
  request(gatewayUrl, account(id), { method: 'DELETE' });

/** The address to open, where the person approves. */
export const startMcpLogin = (
  gatewayUrl: string,
  id: string,
  redirectUri: string,
): Promise<McpLoginStart> =>
  request(gatewayUrl, `${server(id)}/login`, {
    method: 'POST',
    body: JSON.stringify({ redirectUri }),
  });

export const finishMcpLogin = (
  gatewayUrl: string,
  id: string,
  answer: { code: string; state: string },
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, `${server(id)}/login/finish`, {
    method: 'POST',
    body: JSON.stringify(answer),
  });
