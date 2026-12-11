import {
  type GetGatewayDefaultsResponse,
  getGatewayDefaults,
  type UpdateGatewayDefaultsData,
  updateGatewayDefaults,
} from '@jian/protocol';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { gatewayKey } from './gateway';

const defaultsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'defaults'] as const;

export function gatewayDefaultsQuery(gatewayId: string) {
  return queryOptions({
    queryKey: defaultsKey(gatewayId),
    queryFn: ({ signal }) => readJson(getGatewayDefaults(gatewayRequest(gatewayId, signal))),
    staleTime: 30_000,
    retry: false,
  });
}

export function updateGatewayDefaultsMutation(client: QueryClient, gatewayId: string) {
  return {
    mutationFn: (body: UpdateGatewayDefaultsData['body']) =>
      readJson(updateGatewayDefaults({ ...gatewayRequest(gatewayId), body })),
    onSuccess: (defaults: GetGatewayDefaultsResponse) =>
      client.setQueryData(defaultsKey(gatewayId), defaults),
  };
}
