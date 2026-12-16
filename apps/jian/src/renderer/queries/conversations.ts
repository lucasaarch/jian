import type { UpdateConversationData } from '@jian/protocol';
import { mutationOptions, type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { llmApi } from '../api/llm';
import { clearConversationPins } from '../stores/conversationPinsStore';
import { clearConversationRead } from '../stores/conversationReadStore';
import { forgetRecentSources } from '../stores/recentSourcesStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { diskBackedQuery } from './disk-cache';
import { gatewayKey } from './gateway';
import { invalidateUsage } from './llm';

export const conversationsKey = (gatewayId: string) =>
  [...gatewayKey(gatewayId), 'conversations'] as const;

const conversationKeys = {
  agent: (gatewayId: string, agentId: string | null) =>
    [...conversationsKey(gatewayId), agentId] as const,
  list: (gatewayId: string, agentId: string | null) =>
    [...conversationKeys.agent(gatewayId, agentId), 'list'] as const,
  messages: (gatewayId: string, agentId: string | null, conversationId: string | null) =>
    [...conversationKeys.agent(gatewayId, agentId), 'messages', conversationId] as const,
};

export const conversationControlKey = (
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
) => [...conversationKeys.agent(gatewayId, agentId), 'control', conversationId] as const;

export function conversationsQuery(gatewayId: string, agentId: string | null) {
  return queryOptions({
    queryKey: conversationKeys.list(gatewayId, agentId),
    ...(agentId
      ? diskBackedQuery((signal, mode) =>
          llmApi.listConversations(gatewayId, agentId, signal, mode),
        )
      : { queryFn: skipToken }),
  });
}

export function conversationMessagesQuery(
  gatewayId: string,
  agentId: string | null,
  conversationId: string | null,
  before?: string,
) {
  return queryOptions({
    queryKey: [
      ...conversationKeys.messages(gatewayId, agentId, conversationId),
      before ?? null,
    ] as const,
    // A reconnect can miss the recap update. Refresh while a saved call awaits its summary.
    refetchInterval: ({ state }) =>
      state.data?.some(({ liveCall }) => liveCall && liveCall.summary === undefined)
        ? 5_000
        : false,
    ...(agentId && conversationId
      ? diskBackedQuery((signal, mode) =>
          llmApi.readConversation(gatewayId, agentId, conversationId, before, signal, mode),
        )
      : { queryFn: skipToken }),
  });
}

export function deleteConversationMutation(gatewayId: string) {
  return mutationOptions({
    mutationFn: ({ agentId, conversationId }: { agentId: string; conversationId: string }) =>
      llmApi.deleteConversation(gatewayId, agentId, conversationId),
    onSuccess: (_, { agentId, conversationId }, _onMutate, { client }) => {
      removeConversation(client, gatewayId, agentId, conversationId);
      return Promise.all([
        client.invalidateQueries({ queryKey: conversationKeys.list(gatewayId, agentId) }),
        invalidateUsage(client, gatewayId),
      ]);
    },
  });
}

export function updateConversationMutation(
  gatewayId: string,
  agentId: string,
  conversationId: string,
) {
  return mutationOptions({
    mutationFn: (changes: UpdateConversationData['body']) =>
      llmApi.updateConversation(gatewayId, agentId, conversationId, changes),
    onSuccess: (_, _changes, _onMutate, { client }) =>
      client.invalidateQueries({ queryKey: conversationKeys.list(gatewayId, agentId) }),
  });
}

export function removeConversation(
  client: QueryClient,
  gatewayId: string,
  agentId: string,
  conversationId: string,
) {
  useWorkspaceStore.getState().clearDeletedConversation(gatewayId, agentId, conversationId);
  clearConversationPins(gatewayId, agentId, conversationId);
  clearConversationRead(gatewayId, agentId, conversationId);
  client.removeQueries({ queryKey: conversationControlKey(gatewayId, agentId, conversationId) });
  client.removeQueries({ queryKey: conversationKeys.messages(gatewayId, agentId, conversationId) });
}

export function removeAgentConversations(client: QueryClient, gatewayId: string, agentId: string) {
  forgetRecentSources(gatewayId, agentId);
  clearConversationPins(gatewayId, agentId);
  clearConversationRead(gatewayId, agentId);
  client.removeQueries({ queryKey: conversationKeys.agent(gatewayId, agentId) });
}

export function refreshConversation(
  client: QueryClient,
  gatewayId: string,
  agentId: string,
  conversationId: string,
) {
  return Promise.all([
    refreshConversationQueries(client, gatewayId, agentId, conversationId),
    invalidateUsage(client, gatewayId),
  ]);
}

export function refreshConversationQueries(
  client: QueryClient,
  gatewayId: string,
  agentId: string,
  conversationId: string,
) {
  const list = { queryKey: conversationKeys.list(gatewayId, agentId), exact: true };

  return Promise.all([
    // An initial list fetch may still be holding a snapshot from before the title was saved.
    client.cancelQueries(list).then(() => client.invalidateQueries(list)),
    client.invalidateQueries({
      queryKey: conversationKeys.messages(gatewayId, agentId, conversationId),
    }),
    client.invalidateQueries({
      queryKey: conversationControlKey(gatewayId, agentId, conversationId),
    }),
  ]);
}
