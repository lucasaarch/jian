import type {
  AgentMcpServersList,
  AgentMcpServerView,
  ConnectorAccountView,
  CreateMcpServerRequest,
  McpLoginStart,
  McpServersList,
  McpServerView,
  McpToolsList,
  UpdateMcpServerRequest,
} from '@jian/protocol';
import { request } from './gatewayApi';

const account = (id: string) => `/v1/connector-accounts/${encodeURIComponent(id)}`;
const server = (id: string) => `/v1/mcp-servers/${encodeURIComponent(id)}`;

/** Every MCP server the caller sees, with whether each works. Fresh servers answer `checking`. */
export async function listMcpServers(gatewayUrl: string): Promise<McpServerView[]> {
  return (await request<McpServersList>(gatewayUrl, '/v1/mcp-servers')).items;
}

const ofAgent = (agentId: string) => `/v1/agents/${encodeURIComponent(agentId)}/mcp-servers`;
const ofAgentServer = (agentId: string, id: string) =>
  `${ofAgent(agentId)}/${encodeURIComponent(id)}`;

/** The servers one agent reaches, with whether each is on and which of its tools the agent has. */
export const listAgentMcp = (gatewayUrl: string, agentId: string): Promise<AgentMcpServersList> =>
  request(gatewayUrl, ofAgent(agentId));

/** Switches a server on or off for one agent; nobody else's choice changes. */
export const setAgentMcp = (
  gatewayUrl: string,
  agentId: string,
  id: string,
  enabled: boolean,
): Promise<AgentMcpServerView> =>
  request(gatewayUrl, ofAgentServer(agentId, id), {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });

/** What the server offers. It is asked, so it fails when the server is away. */
export const listMcpTools = (
  gatewayUrl: string,
  agentId: string,
  id: string,
): Promise<McpToolsList> => request(gatewayUrl, `${ofAgentServer(agentId, id)}/tools`);

/** The tools the agent has from the server; `null` is every one. */
export const setMcpTools = (
  gatewayUrl: string,
  agentId: string,
  id: string,
  tools: string[] | null,
): Promise<AgentMcpServerView> =>
  request(gatewayUrl, `${ofAgentServer(agentId, id)}/tools`, {
    method: 'PUT',
    body: JSON.stringify({ tools }),
  });

/** The gateway tries the server before it keeps it, and says why when it will not. */
export const createMcpServer = (
  gatewayUrl: string,
  made: CreateMcpServerRequest,
): Promise<ConnectorAccountView> =>
  request(gatewayUrl, '/v1/mcp-servers', { method: 'POST', body: JSON.stringify(made) });

/** Tried like an addition: a change the server does not answer to is refused and not kept. */
export const updateMcpServer = (
  gatewayUrl: string,
  id: string,
  change: UpdateMcpServerRequest,
): Promise<McpServerView> =>
  request(gatewayUrl, server(id), { method: 'PUT', body: JSON.stringify(change) });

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
