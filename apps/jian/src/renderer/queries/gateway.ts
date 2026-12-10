import { checkGatewayHealth } from '@jian/protocol';
import { queryOptions } from '@tanstack/react-query';
import { gatewayClient, readJson } from '../api/client';

export function gatewayHealthQuery() {
  return queryOptions({
    queryKey: ['gateway', 'health'] as const,
    queryFn: ({ signal }) => readJson(checkGatewayHealth({ client: gatewayClient, signal })),
  });
}
