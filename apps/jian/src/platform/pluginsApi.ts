import type {
  ConnectorAccountsPage,
  ConnectorAccountView,
  ConnectStartedView,
  PluginsList,
} from '@jian/protocol';
import { request } from './gatewayApi';

/** The plugins this gateway carries, with the tools each gives every agent. */
export const listPlugins = (gatewayUrl: string): Promise<PluginsList> =>
  request(gatewayUrl, '/v1/plugins');

/**
 * What is connected for the plugins: a page of accounts holds the MCP servers too, which have
 * their own page.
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

/**
 * Starts connecting a plugin for every agent. Its answer names the page to open in the person's
 * browser; for a plugin that connects there, the gateway finishes by itself when that page sends
 * the browser back, and the account appears among the others.
 */
export const startPluginConnect = (
  gatewayUrl: string,
  plugin: { id: string; name: string },
  settings: Record<string, string> = {},
): Promise<ConnectStartedView> =>
  request(gatewayUrl, `/v1/plugins/${encodeURIComponent(plugin.id)}/connect`, {
    method: 'POST',
    body: JSON.stringify({ name: plugin.name, returnTo: gatewayUrl, scope: null, settings }),
  });

/**
 * Connects a plugin for every agent with what its fields asked for. The plugin checks it with its
 * service before anything is kept, and the gateway says why when it will not; the secret goes to
 * the vault and never comes back. Two calls of the generic connect flow: a plugin that asks for
 * no sign-in on a page of its own has nothing to wait for between them.
 */
export async function connectPlugin(
  gatewayUrl: string,
  plugin: { id: string; name: string },
  settings: Record<string, string>,
): Promise<ConnectorAccountView> {
  const started = await startPluginConnect(gatewayUrl, plugin, settings);
  return request(gatewayUrl, `/v1/plugins/${encodeURIComponent(plugin.id)}/connect/finish`, {
    method: 'POST',
    body: JSON.stringify({ accountRef: started.accountRef }),
  });
}

/** Takes a plugin away from every agent, and its secret out of the vault. */
export const disconnectPlugin = (gatewayUrl: string, id: string): Promise<null> =>
  request(gatewayUrl, `/v1/connector-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
