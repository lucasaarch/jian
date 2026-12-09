import type {
  AgentConnectorsList,
  AgentConnectorView,
  ConnectorAccountsPage,
  ConnectorAccountView,
  ConnectorToolsList,
  ConnectStartedView,
  ConnectStatusView,
  PluginsList,
  RunActionRequest,
  RunActionView,
} from '@jian/protocol';
import { request } from './gatewayApi';

/** The plugins this gateway carries, with the tools each gives every agent. */
export const listPlugins = (gatewayUrl: string): Promise<PluginsList> =>
  request(gatewayUrl, '/v1/plugins');

export interface PluginPageData {
  identity: string | null;
  accounts: {
    id: string;
    name: string;
    data?: { pull?: unknown; sections?: Record<string, unknown[]> };
    error?: string;
  }[];
}

/** Reads data for a page owned by a connected plugin. */
export const getPluginPage = (
  gatewayUrl: string,
  plugin: string,
  page: string,
  query: Record<string, string>,
): Promise<PluginPageData> => {
  const params = new URLSearchParams(query);
  return request(
    gatewayUrl,
    `/v1/plugins/${encodeURIComponent(plugin)}/pages/${encodeURIComponent(page)}?${params}`,
  );
};

/** Runs a direct action the connected plugin offers for one service item. */
export const runPluginAction = (
  gatewayUrl: string,
  plugin: string,
  action: string,
  body: RunActionRequest,
): Promise<RunActionView> =>
  request(
    gatewayUrl,
    `/v1/plugins/${encodeURIComponent(plugin)}/actions/${encodeURIComponent(action)}`,
    { method: 'POST', body: JSON.stringify(body) },
  );

/**
 * What is connected for the plugins. MCP servers are accounts too, but they are read with how
 * each is reached and whether it works (`listMcpServers`), so they are left out here.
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

const connectRoute = (plugin: string) => `/v1/plugins/${encodeURIComponent(plugin)}/connect`;

/**
 * Starts connecting a plugin for every agent. The answer has the address where the person
 * approves it, when the plugin signs in on a page of its service, and the reference to follow it
 * by. The service sends the person back to the gateway's own page, which finishes the connect.
 */
export const startPluginConnect = (
  gatewayUrl: string,
  plugin: { id: string; name: string },
  settings: Record<string, string> = {},
): Promise<ConnectStartedView> =>
  request(gatewayUrl, connectRoute(plugin.id), {
    method: 'POST',
    body: JSON.stringify({ name: plugin.name, scope: null, settings }),
  });

/** Finishes a connect that signs in on no page: the plugin checked what its fields were given. */
export const finishPluginConnect = (
  gatewayUrl: string,
  plugin: string,
  accountRef: string,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, `${connectRoute(plugin)}/finish`, {
    method: 'POST',
    body: JSON.stringify({ accountRef }),
  });

/**
 * Where a connect the person finishes in the browser stands: pending, connected or failed. A
 * reference past its ten minutes is a 404.
 */
export const connectStatus = (
  gatewayUrl: string,
  plugin: string,
  accountRef: string,
): Promise<ConnectStatusView> =>
  request(gatewayUrl, `${connectRoute(plugin)}/${encodeURIComponent(accountRef)}`);

/**
 * Connects a plugin with what its fields asked for. The plugin checks it with its service before
 * anything is kept, and the gateway says why when it will not; the secret goes to the vault and
 * never comes back. Nothing is approved on a page between the two calls.
 */
export async function connectPlugin(
  gatewayUrl: string,
  plugin: { id: string; name: string },
  settings: Record<string, string>,
): Promise<ConnectorAccountView> {
  const started = await startPluginConnect(gatewayUrl, plugin, settings);
  return finishPluginConnect(gatewayUrl, plugin.id, started.accountRef);
}

/** Takes a plugin away from every agent, and its secret out of the vault. */
export const disconnectPlugin = (gatewayUrl: string, id: string): Promise<null> =>
  request(gatewayUrl, `/v1/connector-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Gives a connected plugin account a new name. */
export const renamePluginAccount = (
  gatewayUrl: string,
  id: string,
  name: string,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, `/v1/connector-accounts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });

const ofAgent = (agentId: string) => `/v1/agents/${encodeURIComponent(agentId)}/connectors`;
const ofAgentAccount = (agentId: string, id: string) =>
  `${ofAgent(agentId)}/${encodeURIComponent(id)}`;

/**
 * The accounts one agent reaches, native plugins' and MCP servers', with whether each is on for it
 * and which of its tools it has. One made for other agents only is not among them.
 */
export const listAgentPlugins = (
  gatewayUrl: string,
  agentId: string,
): Promise<AgentConnectorsList> => request(gatewayUrl, ofAgent(agentId));

/** Switches an account on or off for one agent; nobody else's choice changes. */
export const setAgentPlugin = (
  gatewayUrl: string,
  agentId: string,
  id: string,
  enabled: boolean,
): Promise<AgentConnectorView> =>
  request(gatewayUrl, ofAgentAccount(agentId, id), {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });

/** What the account offers. Its service is asked, so it fails when the service is away. */
export const listPluginTools = (
  gatewayUrl: string,
  agentId: string,
  id: string,
): Promise<ConnectorToolsList> => request(gatewayUrl, `${ofAgentAccount(agentId, id)}/tools`);

/** The tools the agent has from the account; `null` is every one. */
export const setPluginTools = (
  gatewayUrl: string,
  agentId: string,
  id: string,
  tools: string[] | null,
): Promise<AgentConnectorView> =>
  request(gatewayUrl, `${ofAgentAccount(agentId, id)}/tools`, {
    method: 'PUT',
    body: JSON.stringify({ tools }),
  });
