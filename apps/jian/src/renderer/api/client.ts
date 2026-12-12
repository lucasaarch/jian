import { createClient } from '@jian/protocol/client';
import { APP_URL, LOCAL_GATEWAY_UNAVAILABLE_HEADER } from '../../shared/desktop';
import { GATEWAY_CACHE_HEADER } from '../../shared/gateway-cache';
import { useLocalGatewayIssueStore } from '../stores/localGatewayIssueStore';
import { GatewayHttpError, LocalGatewayUnavailableError } from './errors';

// The Electron protocol adds the local gateway token in the main process.
export const gatewayClient = createClient({ redirect: 'error' });

export function gatewayBaseUrl(gatewayId: string) {
  return `${APP_URL}/gateways/${encodeURIComponent(gatewayId)}`;
}

export function gatewayRequest(gatewayId: string, signal?: AbortSignal, mode?: 'disk') {
  const timeout = AbortSignal.timeout(15_000);
  return {
    client: gatewayClient,
    baseUrl: gatewayBaseUrl(gatewayId),
    headers: mode === 'disk' ? { [GATEWAY_CACHE_HEADER]: 'read' } : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
}

interface GatewayResult<T> {
  response?: Response;
  data?: T;
  error?: unknown;
}

export function ensureSuccess({ response, error }: GatewayResult<unknown>): Response {
  if (!response) {
    if (error instanceof Error) throw error;
    throw new Error('Could not reach the gateway.');
  }
  if (response.ok) return response;
  if (response.status === 503 && response.headers.get(LOCAL_GATEWAY_UNAVAILABLE_HEADER) === '1') {
    useLocalGatewayIssueStore.setState({ unavailable: true });
    throw new LocalGatewayUnavailableError();
  }

  const message =
    error && typeof error === 'object' && 'error' in error && typeof error.error === 'string'
      ? error.error
      : `Gateway request failed (${response.status}).`;
  throw new GatewayHttpError(response.status, message);
}

export async function readJson<T>(request: Promise<GatewayResult<T>>): Promise<T> {
  const result = await request;
  ensureSuccess(result);
  if (result.data === undefined) throw new Error('The gateway returned an empty response.');
  return result.data;
}
