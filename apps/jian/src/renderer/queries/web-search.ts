import { queryOptions } from '@tanstack/react-query';
import { webSearchApi } from '../api/web-search';
import { gatewayKey } from './gateway';

export function webSearchStatusQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...gatewayKey(gatewayId), 'web-search'] as const,
    queryFn: ({ signal }) => webSearchApi.status(gatewayId, signal),
  });
}
