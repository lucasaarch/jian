import { GATEWAY_CACHE_HEADER } from '../../shared/gateway-cache';
import { gatewayBaseUrl } from './client';

export async function hasCachedCatalog(gatewayId: string, signal: AbortSignal): Promise<boolean> {
  const response = await fetch(`${gatewayBaseUrl(gatewayId)}/v1/catalog`, {
    method: 'HEAD',
    headers: { [GATEWAY_CACHE_HEADER]: 'read' },
    signal,
  });
  return response.ok;
}

export async function preloadCatalog(gatewayId: string, signal: AbortSignal): Promise<boolean> {
  const response = await fetch(`${gatewayBaseUrl(gatewayId)}/v1/catalog`, {
    headers: { [GATEWAY_CACHE_HEADER]: 'warm' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  // The main process consumes the response body and only sends back a status.
  return response.status === 204;
}
