import { queryOptions, skipToken } from '@tanstack/react-query';
import { groupsApi } from '../api/groups';
import { gatewayKey } from './gateway';

export const groupsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'groups'] as const;

export function groupsQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...groupsKey(gatewayId), 'list'],
    queryFn: ({ signal }) => groupsApi.list(gatewayId, signal),
  });
}

export function groupQuery(gatewayId: string, groupId: string | undefined, sending: boolean) {
  return queryOptions({
    queryKey: [...groupsKey(gatewayId), groupId],
    queryFn: groupId ? ({ signal }) => groupsApi.read(gatewayId, groupId, signal) : skipToken,
    refetchInterval: ({ state }) =>
      sending || state.data?.messages.some(({ status }) => status === 'pending') ? 1000 : false,
  });
}
