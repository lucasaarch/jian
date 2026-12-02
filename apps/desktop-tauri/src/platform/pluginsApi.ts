import type {
  ConnectGithubRequest,
  ConnectorAccountsPage,
  ConnectorAccountView,
  PluginsList,
} from '@jian/protocol';
import { request } from './gatewayApi';

/** The plugins this gateway offers, with the tools each gives every agent. */
export const listPlugins = (gatewayUrl: string): Promise<PluginsList> =>
  request(gatewayUrl, '/v1/plugins');

/**
 * What is connected for the plugins: a page of accounts holds the MCP servers too, which are not
 * plugins here.
 */
export async function listPluginAccounts(gatewayUrl: string): Promise<ConnectorAccountView[]> {
  const accounts: ConnectorAccountView[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page: ConnectorAccountsPage = await request(
      gatewayUrl,
      `/v1/connector-accounts?${query}`,
    );
    accounts.push(...page.items.filter((one) => one.plugin !== 'mcp'));
    cursor = page.nextCursor;
  } while (cursor);
  return accounts;
}

/** The gateway asks GitHub whose the token is before it keeps it, and says why when it will not. */
export const connectGithub = (
  gatewayUrl: string,
  made: ConnectGithubRequest,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, '/v1/plugins/github', { method: 'POST', body: JSON.stringify(made) });

/** Takes a plugin away from every agent, and its secret out of the vault. */
export const disconnectPlugin = (gatewayUrl: string, id: string): Promise<null> =>
  request(gatewayUrl, `/v1/connector-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
