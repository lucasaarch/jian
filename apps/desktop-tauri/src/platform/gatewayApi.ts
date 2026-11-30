import type {
  AgentSummary,
  AgentsPage,
  ApiError,
  ChannelAccountsView,
  ChannelAccountView,
  ChannelStateView,
  CodexDeviceLoginStarted,
  CodexDeviceLoginStatus,
  CreateAgentRequest,
  CreateChannelAccountRequest,
  CreateProviderRequest,
  GatewayHealth,
  PairChannelRequest,
  ProviderAccountSummary,
  ProvidersPage,
  StartCodexDeviceLogin,
} from '@jian/protocol';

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
    super(message);
  }
}

export async function request<T>(gatewayUrl: string, path: string, init?: RequestInit): Promise<T> {
  const baseUrl = gatewayUrl.endsWith('/') ? gatewayUrl : `${gatewayUrl}/`;
  const url = new URL(path.replace(/^\//, ''), baseUrl);
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body) headers.set('Content-Type', 'application/json');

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
      health.database !== 'up' ||
      !('mode' in health) ||
      (health.mode !== 'local' && health.mode !== 'server')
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
  body: StartCodexDeviceLogin,
): Promise<CodexDeviceLoginStarted> {
  return request<CodexDeviceLoginStarted>(gatewayUrl, '/v1/providers/codex/device/start', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function readCodexDeviceLoginStatus(
  gatewayUrl: string,
  loginId: string,
  signal?: AbortSignal,
): Promise<CodexDeviceLoginStatus> {
  return request<CodexDeviceLoginStatus>(
    gatewayUrl,
    `/v1/providers/codex/device/${encodeURIComponent(loginId)}`,
    { signal },
  );
}

export async function createAgent(
  gatewayUrl: string,
  body: CreateAgentRequest,
): Promise<AgentSummary> {
  return request<AgentSummary>(gatewayUrl, '/v1/agents', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
