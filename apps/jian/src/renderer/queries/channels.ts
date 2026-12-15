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
    refetchInterval: ({ state }) => {
      const status = state.data?.status;
      if (status === 'connecting' || status === 'qr') return 1500;
      return status === 'error' || status === 'connected' ? 5000 : false;
    },
  });
}

export function contactsQuery(gatewayId: string, agentId: string) {
  return queryOptions({
    queryKey: [...agentsKey(gatewayId), agentId, 'contacts'],
    queryFn: ({ signal }) => channelsApi.contacts(gatewayId, agentId, signal),
  });
}

export function contactAvatarQuery(gatewayId: string, agentId: string, contactId: string) {
  return queryOptions({
    queryKey: [...agentsKey(gatewayId), agentId, 'contact-avatar', contactId],
    queryFn: ({ signal }) => channelsApi.contactAvatar(gatewayId, agentId, contactId, signal),
    staleTime: 30 * 60_000,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.pending && state.dataUpdateCount < 6 ? 5000 : false,
  });
}
