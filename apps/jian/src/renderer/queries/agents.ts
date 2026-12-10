import type { UpdateAgentData } from '@jian/protocol';
import { mutationOptions, queryOptions, skipToken } from '@tanstack/react-query';
import { agentsApi } from '../api/agents';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { removeAgentConversations } from './conversations';
import { diskBackedQuery } from './disk-cache';
import { gatewayKey } from './gateway';
import { invalidateUsage } from './llm';

export const agentsKey = (gatewayId: string) => [...gatewayKey(gatewayId), 'agents'] as const;
const agentKey = (gatewayId: string, id: string | null) =>
  [...agentsKey(gatewayId), 'detail', id] as const;

export function agentsQuery(gatewayId: string) {
  return queryOptions({
    queryKey: [...agentsKey(gatewayId), 'list'] as const,
    ...diskBackedQuery((signal, mode) => agentsApi.list(gatewayId, signal, mode)),
  });
}

export function agentQuery(gatewayId: string, id: string | null) {
  return queryOptions({
    queryKey: agentKey(gatewayId, id),
    ...(id
      ? diskBackedQuery((signal, mode) => agentsApi.read(gatewayId, id, signal, mode))
      : { queryFn: skipToken }),
  });
}

export function createAgentMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: (body: Parameters<typeof agentsApi.create>[1]) => agentsApi.create(gatewayId, body),
    onSuccess: (agent, _input, _onMutate, { client }) => {
      client.setQueryData(agentKey(gatewayId, agent.id), agent);
      return client.invalidateQueries({ queryKey: agentsQuery(gatewayId).queryKey });
    },
  });
}

export function updateAgentMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: ({ id, changes }: { id: string; changes: UpdateAgentData['body'] }) =>
      agentsApi.update(gatewayId, id, changes),
    onSuccess: (_agent, { id }, _onMutate, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: agentsQuery(gatewayId).queryKey }),
        client.invalidateQueries({ queryKey: agentKey(gatewayId, id) }),
      ]),
  });
}

export function deleteAgentMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: (id: string) => agentsApi.delete(gatewayId, id),
    onSuccess: (_, id, _onMutate, { client }) => {
      useWorkspaceStore.getState().clearDeletedAgent(gatewayId, id);
      client.removeQueries({ queryKey: agentKey(gatewayId, id) });
      removeAgentConversations(client, gatewayId, id);
      return Promise.all([
        client.invalidateQueries({ queryKey: agentsQuery(gatewayId).queryKey }),
        invalidateUsage(client, gatewayId),
      ]);
    },
  });
}
