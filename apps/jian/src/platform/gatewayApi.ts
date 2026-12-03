import type {
  AgentProactivityView,
  AgentSummary,
  AgentsPage,
  ApiError,
  ChannelAccountsView,
  ChannelAccountView,
  ChannelOwnerCodeView,
  ChannelStateView,
  CreateAgentRequest,
  CreateChannelAccountRequest,
  CreateProviderRequest,
  DeviceSignInStarted,
  DeviceSignInStatus,
  GatewayHealth,
  PairChannelRequest,
  ProviderAccountSummary,
  ProvidersPage,
  SetAgentProactivityRequest,
  StartDeviceSignIn,
  UpdateAgentRequest,
  UpdateProviderRequest,
} from '@jian/protocol';
import { sentence } from '../lib/format';

export interface GatewaySetup {
  agents: AgentSummary[];
  providers: ProviderAccountSummary[];
}

function isApiError(value: unknown): value is ApiError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    typeof value.message === 'string'
  );
}

/** What the gateway refused, with why as it says it. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(sentence(message));
  }
}

let credential = '';

/** The token the panel signs its requests with. Held in memory only; empty until a session sets it. */
export function setGatewayCredential(token: string): void {
  credential = token;
}

export const gatewayCredential = (): string => credential;

/** The headers that sign a request; none while there is no credential. */
export function authHeaders(): Record<string, string> {
  return credential ? { Authorization: `Bearer ${credential}` } : {};
}

export async function request<T>(gatewayUrl: string, path: string, init?: RequestInit): Promise<T> {
  const baseUrl = gatewayUrl.endsWith('/') ? gatewayUrl : `${gatewayUrl}/`;
  const url = new URL(path.replace(/^\//, ''), baseUrl);
  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(authHeaders())) headers.set(name, value);
  headers.set('Accept', 'application/json');
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const response = await fetch(url, { ...init, headers, cache: 'no-store' });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const said = isApiError(body) ? body.message : `The gateway returned HTTP ${response.status}.`;
    throw new GatewayError(said, response.status);
  }
  return body as T;
}

const HEALTH_TIMEOUT_MS = 2_000;

export async function getGatewayHealth(
  gatewayUrl: string,
  signal?: AbortSignal,
): Promise<GatewayHealth> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });

  try {
    const health: unknown = await request(gatewayUrl, '/health', {
      signal: controller.signal,
    });
    if (
      typeof health !== 'object' ||
      health === null ||
      !('status' in health) ||
      health.status !== 'ok' ||
      !('database' in health) ||
      health.database !== 'up'
    ) {
      throw new Error('The Jian gateway is not healthy yet.');
    }
    return health as GatewayHealth;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

async function listAgents(gatewayUrl: string, signal?: AbortSignal): Promise<AgentSummary[]> {
  const agents: AgentSummary[] = [];
  let cursor: string | null = null;

  do {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page = await request<AgentsPage>(gatewayUrl, `/v1/agents?${query}`, { signal });
    agents.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  return agents;
}

export async function loadGatewaySetup(
  gatewayUrl: string,
  signal?: AbortSignal,
): Promise<GatewaySetup> {
  const [agents, providers] = await Promise.all([
    listAgents(gatewayUrl, signal),
    request<ProvidersPage>(gatewayUrl, '/v1/providers', { signal }),
  ]);
  return {
    agents,
    providers: providers.items,
  };
}

export async function listChannelAccounts(
  gatewayUrl: string,
  agentId: string,
  signal?: AbortSignal,
): Promise<ChannelAccountView[]> {
  const channels = await request<ChannelAccountsView>(
    gatewayUrl,
    `/v1/agents/${encodeURIComponent(agentId)}/channels`,
    { signal },
  );
  return channels.accounts;
}

export function createChannelAccount(
  gatewayUrl: string,
  agentId: string,
  body: CreateChannelAccountRequest,
): Promise<ChannelAccountView> {
  return request<ChannelAccountView>(
    gatewayUrl,
    `/v1/agents/${encodeURIComponent(agentId)}/channels`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export function readChannelState(
  gatewayUrl: string,
  channelId: string,
  signal?: AbortSignal,
): Promise<ChannelStateView> {
  return request<ChannelStateView>(gatewayUrl, `/v1/channels/${encodeURIComponent(channelId)}`, {
    signal,
  });
}

export function startChannelPairing(
  gatewayUrl: string,
  channelId: string,
  body: PairChannelRequest,
): Promise<ChannelStateView> {
  return request<ChannelStateView>(
    gatewayUrl,
    `/v1/channels/${encodeURIComponent(channelId)}/pairing`,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

/** A one-time code the person who connected the account sends back from it, to be its owner. */
export function createChannelOwnerCode(
  gatewayUrl: string,
  channelId: string,
): Promise<ChannelOwnerCodeView> {
  return request<ChannelOwnerCodeView>(
    gatewayUrl,
    `/v1/channels/${encodeURIComponent(channelId)}/owner-code`,
    { method: 'POST', body: '{}' },
  );
}

export async function activateProvider(
  gatewayUrl: string,
  providerId: string,
): Promise<ProviderAccountSummary> {
  return request<ProviderAccountSummary>(
    gatewayUrl,
    `/v1/providers/${encodeURIComponent(providerId)}/activate`,
    { method: 'POST', body: '{}' },
  );
}

export const renameProvider = (
  gatewayUrl: string,
  providerId: string,
  label: string,
): Promise<ProviderAccountSummary> =>
  request(gatewayUrl, `/v1/providers/${encodeURIComponent(providerId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ label } satisfies UpdateProviderRequest),
  });

/** Forgets the account and its key. */
export const revokeProvider = (gatewayUrl: string, providerId: string): Promise<unknown> =>
  request(gatewayUrl, `/v1/providers/${encodeURIComponent(providerId)}/revoke`, {
    method: 'POST',
    body: '{}',
  });

export async function saveProvider(
  gatewayUrl: string,
  body: CreateProviderRequest,
): Promise<ProviderAccountSummary> {
  const created = await request<ProviderAccountSummary>(gatewayUrl, '/v1/providers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return activateProvider(gatewayUrl, created.id);
}

export function startCodexDeviceLogin(
  gatewayUrl: string,
  body: StartDeviceSignIn,
): Promise<DeviceSignInStarted> {
  return request<DeviceSignInStarted>(gatewayUrl, '/v1/providers/openai/sign-in/device/start', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function readCodexDeviceLoginStatus(
  gatewayUrl: string,
  loginId: string,
  signal?: AbortSignal,
): Promise<DeviceSignInStatus> {
  return request<DeviceSignInStatus>(
    gatewayUrl,
    `/v1/providers/openai/sign-in/device/${encodeURIComponent(loginId)}`,
    { signal },
  );
}

const agent = (id: string) => `/v1/agents/${encodeURIComponent(id)}`;

/** Changes an agent. What is null stays as it was. */
export const updateAgent = (
  gatewayUrl: string,
  id: string,
  changes: Partial<UpdateAgentRequest>,
): Promise<AgentSummary> => {
  const body: UpdateAgentRequest = {
    name: null,
    description: null,
    instructions: null,
    avatar: null,
    ...changes,
  };
  return request(gatewayUrl, agent(id), { method: 'PATCH', body: JSON.stringify(body) });
};

export const archiveAgent = (gatewayUrl: string, id: string): Promise<AgentSummary> =>
  request(gatewayUrl, `${agent(id)}/archive`, { method: 'POST', body: '{}' });

export const readProactivity = (gatewayUrl: string, id: string): Promise<AgentProactivityView> =>
  request(gatewayUrl, `${agent(id)}/proactivity`);

export const saveProactivity = (
  gatewayUrl: string,
  id: string,
  body: SetAgentProactivityRequest,
): Promise<AgentProactivityView> =>
  request(gatewayUrl, `${agent(id)}/proactivity`, { method: 'PUT', body: JSON.stringify(body) });

export async function createAgent(
  gatewayUrl: string,
  body: CreateAgentRequest,
): Promise<AgentSummary> {
  return request<AgentSummary>(gatewayUrl, '/v1/agents', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
