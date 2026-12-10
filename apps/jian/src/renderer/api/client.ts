import { createClient } from '@jian/protocol/client';
import { APP_URL } from '../../shared/desktop';
import { GatewayHttpError } from './errors';

// The Electron protocol adds the local gateway token in the main process.
export const gatewayClient = createClient({ baseUrl: APP_URL, redirect: 'error' });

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
