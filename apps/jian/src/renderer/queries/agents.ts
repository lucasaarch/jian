import type { UpdateAgentData } from '@jian/protocol';
import { mutationOptions, queryOptions, skipToken } from '@tanstack/react-query';
import { agentsApi } from '../api/agents';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { removeAgentConversations } from './conversations';
import { invalidateUsage } from './llm';

const agentsKey = ['agents', 'list'] as const;
const agentKey = (id: string | null) => ['agents', 'detail', id] as const;

export function agentsQuery() {
  return queryOptions({
    queryKey: agentsKey,
    queryFn: ({ signal }) => agentsApi.list(signal),
  });
}

export function agentQuery(id: string | null) {
  return queryOptions({
    queryKey: agentKey(id),
    queryFn: id ? ({ signal }) => agentsApi.read(id, signal) : skipToken,
  });
}

export function createAgentMutation() {
  return mutationOptions({
    mutationFn: agentsApi.create,
    onSuccess: (agent, _input, _onMutate, { client }) => {
      client.setQueryData(agentKey(agent.id), agent);
      return client.invalidateQueries({ queryKey: agentsKey });
    },
  });
}

export function updateAgentMutation() {
  return mutationOptions({
    mutationFn: ({ id, changes }: { id: string; changes: UpdateAgentData['body'] }) =>
      agentsApi.update(id, changes),
    onSuccess: (_agent, { id }, _onMutate, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: agentsKey }),
        client.invalidateQueries({ queryKey: agentKey(id) }),
      ]),
  });
}

export function deleteAgentMutation() {
  return mutationOptions({
    mutationFn: agentsApi.delete,
    onSuccess: (_, id, _onMutate, { client }) => {
      useWorkspaceStore.getState().clearDeletedAgent(id);
      client.removeQueries({ queryKey: agentKey(id) });
      removeAgentConversations(client, id);
      return Promise.all([
        client.invalidateQueries({ queryKey: agentsKey }),
        invalidateUsage(client),
      ]);
    },
  });
}
