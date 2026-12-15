import { queryOptions, skipToken } from '@tanstack/react-query';
import { conversationControlApi } from '../api/conversation-control';
import { GatewayHttpError } from '../api/errors';
import { conversationControlKey } from './conversations';

export function conversationControlQuery(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  working: boolean,
) {
  return queryOptions({
    queryKey: conversationControlKey(gatewayId, agentId, conversationId),
    queryFn: conversationId
      ? ({ signal }) => conversationControlApi.read(gatewayId, agentId, conversationId, signal)
      : skipToken,
    retry: false,
    refetchInterval: ({ state }) => {
      if (state.error instanceof GatewayHttpError && state.error.status === 404) return false;
      return working || state.data?.runId ? 1000 : 10000;
    },
  });
}
