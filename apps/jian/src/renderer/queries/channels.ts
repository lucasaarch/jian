import { queryOptions } from '@tanstack/react-query';
import { channelsApi } from '../api/channels';
import { agentsKey } from './agents';

export function channelsQuery(gatewayId: string, agentId: string) {
  return queryOptions({
    queryKey: [...agentsKey(gatewayId), agentId, 'channels'],
    queryFn: ({ signal }) => channelsApi.list(gatewayId, agentId, signal),
  });
}

export function channelConnectionQuery(gatewayId: string, agentId: string, channelId: string) {
  return queryOptions({
    queryKey: [...channelsQuery(gatewayId, agentId).queryKey, channelId, 'connection'],
    queryFn: ({ signal }) => channelsApi.connection(gatewayId, agentId, channelId, signal),
    refetchInterval: ({ state }) =>
      state.data?.status === 'connecting' || state.data?.status === 'qr' ? 1500 : false,
  });
}

export function contactsQuery(gatewayId: string, agentId: string) {
  return queryOptions({
    queryKey: [...agentsKey(gatewayId), agentId, 'contacts'],
    queryFn: ({ signal }) => channelsApi.contacts(gatewayId, agentId, signal),
  });
}
