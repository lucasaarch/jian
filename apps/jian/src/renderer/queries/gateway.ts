import { checkGatewayHealth, getGatewayCatalog } from '@jian/protocol';
import { queryOptions } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';

import { diskBackedQuery } from './disk-cache';

export const gatewayKey = (gatewayId: string) => ['gateway', gatewayId] as const;

export function gatewayHealthQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...gatewayKey(gatewayId), 'health'] as const,
    queryFn: ({ signal }) => readJson(checkGatewayHealth(gatewayRequest(gatewayId, signal))),
  });
}

export function gatewayCatalogQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...gatewayKey(gatewayId), 'catalog'] as const,
    ...diskBackedQuery((signal, mode) =>
      readJson(getGatewayCatalog(gatewayRequest(gatewayId, signal, mode))),
    ),
  });
}
