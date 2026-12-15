import { queryOptions, skipToken } from '@tanstack/react-query';
import { schedulesApi } from '../api/schedules';
import { agentsKey } from './agents';

export const schedulesKey = (gatewayId: string, agentId: string) =>
  [...agentsKey(gatewayId), agentId, 'schedules'] as const;

export function schedulesQuery(gatewayId: string, agentId: string) {
  return queryOptions({
    queryKey: [...schedulesKey(gatewayId, agentId), 'list'],
    queryFn: ({ signal }) => schedulesApi.list(gatewayId, agentId, signal),
  });
}

export function scheduleQuery(gatewayId: string, agentId: string, scheduleId?: string) {
  return queryOptions({
    queryKey: [...schedulesKey(gatewayId, agentId), 'detail', scheduleId],
    queryFn: scheduleId
      ? ({ signal }) => schedulesApi.get(gatewayId, agentId, scheduleId, signal)
      : skipToken,
  });
}

export function scheduleHistoryQuery(gatewayId: string, agentId: string, scheduleId: string) {
  return queryOptions({
    queryKey: [...schedulesKey(gatewayId, agentId), 'history', scheduleId],
    queryFn: ({ signal }) => schedulesApi.history(gatewayId, agentId, scheduleId, signal),
    refetchInterval: ({ state }) =>
      state.data?.runs.some(({ status }) => status === 'queued' || status === 'running')
        ? 1500
        : false,
  });
}
