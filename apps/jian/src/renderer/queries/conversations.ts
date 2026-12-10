import { mutationOptions, type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { llmApi } from '../api/llm';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { invalidateUsage } from './llm';

const conversationKeys = {
  agent: (agentId: string | null) => ['llm', 'conversations', agentId] as const,
  list: (agentId: string | null) => [...conversationKeys.agent(agentId), 'list'] as const,
  messages: (agentId: string | null, conversationId: string | null) =>
    [...conversationKeys.agent(agentId), 'messages', conversationId] as const,
};

export function conversationsQuery(agentId: string | null) {
  return queryOptions({
    queryKey: conversationKeys.list(agentId),
    queryFn: agentId ? ({ signal }) => llmApi.listConversations(agentId, signal) : skipToken,
  });
}

export function conversationMessagesQuery(
  agentId: string | null,
  conversationId: string | null,
  before?: string,
) {
  return queryOptions({
    queryKey: [...conversationKeys.messages(agentId, conversationId), before ?? null] as const,
    queryFn:
      agentId && conversationId
        ? ({ signal }) => llmApi.readConversation(agentId, conversationId, before, signal)
        : skipToken,
    // History pages can reach the gateway's byte limit, so release unused pages quickly.
    gcTime: 60_000,
  });
}

export function deleteConversationMutation() {
  return mutationOptions({
    mutationFn: ({ agentId, conversationId }: { agentId: string; conversationId: string }) =>
      llmApi.deleteConversation(agentId, conversationId),
    onSuccess: (_, { agentId, conversationId }, _onMutate, { client }) => {
      useWorkspaceStore.getState().clearDeletedConversation(agentId, conversationId);
      client.removeQueries({ queryKey: conversationKeys.messages(agentId, conversationId) });
      return Promise.all([
        client.invalidateQueries({ queryKey: conversationKeys.list(agentId) }),
        invalidateUsage(client),
      ]);
    },
  });
}

export function removeAgentConversations(client: QueryClient, agentId: string) {
  client.removeQueries({ queryKey: conversationKeys.agent(agentId) });
}

export function refreshConversation(client: QueryClient, agentId: string, conversationId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: conversationKeys.list(agentId) }),
    client.invalidateQueries({ queryKey: conversationKeys.messages(agentId, conversationId) }),
    invalidateUsage(client),
  ]);
}
