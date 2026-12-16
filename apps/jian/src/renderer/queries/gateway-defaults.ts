import {
  type GetGatewayDefaultsResponse,
  getAgentDefaults,
  getGatewayDefaults,
  type SaveAgentDefaultsData,
  saveAgentDefaults,
  type UpdateGatewayDefaultsData,
  updateGatewayDefaults,
} from '@jian/protocol';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { gatewayKey } from './gateway';

export const gatewayDefaultsKey = (gatewayId: string) =>
  [...gatewayKey(gatewayId), 'defaults'] as const;

export function gatewayDefaultsQuery(gatewayId: string) {
  return queryOptions({
    queryKey: gatewayDefaultsKey(gatewayId),
    queryFn: ({ signal }) => readJson(getGatewayDefaults(gatewayRequest(gatewayId, signal))),
    staleTime: 30_000,
    retry: false,
  });
}

export function updateGatewayDefaultsMutation(client: QueryClient, gatewayId: string) {
  return {
    mutationFn: (body: UpdateGatewayDefaultsData['body']) =>
      readJson(updateGatewayDefaults({ ...gatewayRequest(gatewayId), body })),
    onSuccess: (defaults: GetGatewayDefaultsResponse) => {
      client.setQueryData(gatewayDefaultsKey(gatewayId), defaults);
      void client.invalidateQueries({ queryKey: [...gatewayDefaultsKey(gatewayId), 'agent'] });
    },
  };
}

export function agentDefaultsQuery(gatewayId: string, agentId: string) {
  return queryOptions({
    queryKey: [...gatewayDefaultsKey(gatewayId), 'agent', agentId],
    queryFn: ({ signal }) =>
      readJson(
        getAgentDefaults({
          ...gatewayRequest(gatewayId, signal),
          path: { agentId },
        }),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

export function saveAgentDefaultsMutation(client: QueryClient, gatewayId: string, agentId: string) {
  return {
    mutationFn: async (body: SaveAgentDefaultsData['body']) => {
      const defaults = await readJson(
        saveAgentDefaults({
          ...gatewayRequest(gatewayId),
          path: { agentId },
          body,
        }),
      );
      client.setQueryData(agentDefaultsQuery(gatewayId, agentId).queryKey, defaults);
      return defaults;
    },
  };
}
