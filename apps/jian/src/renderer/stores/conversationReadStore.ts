import type { ListConversationsResponse } from '@jian/protocol';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type Thread = ListConversationsResponse[number];
export interface ConversationIdentity {
  gatewayId: string;
  agentId: string;
  conversationId: string;
}

const agentKey = (gatewayId: string, agentId: string) => JSON.stringify([gatewayId, agentId]);
const empty: Readonly<Record<string, string>> = {};

const readStore = create<{ seen: Record<string, Record<string, string>> }>()(
  persist(() => ({ seen: {} }), { name: 'jian-conversation-read-state' }),
);

export function useSeenCompletions(gatewayId: string, agentId: string) {
  return readStore(({ seen }) => seen[agentKey(gatewayId, agentId)] ?? empty);
}

export function markConversationRead(identity: ConversationIdentity, thread: Thread | undefined) {
  if (thread?.status !== 'done') return;
  const { gatewayId, agentId, conversationId } = identity;
  const key = agentKey(gatewayId, agentId);
  const completedAt = completionTime(thread);
  readStore.setState(({ seen }) => {
    if ((seen[key]?.[conversationId] ?? '') >= completedAt) return { seen };
    return { seen: { ...seen, [key]: { ...seen[key], [conversationId]: completedAt } } };
  });
}

export function clearConversationRead(gatewayId: string, agentId: string, conversationId?: string) {
  const key = agentKey(gatewayId, agentId);
  readStore.setState(({ seen }) => {
    if (!seen[key]) return { seen };
    const next = { ...seen };
    const entries = { ...seen[key] };
    if (conversationId) delete entries[conversationId];
    if (conversationId && Object.keys(entries).length) next[key] = entries;
    else delete next[key];
    return { seen: next };
  });
}

export function completionTime(thread: Thread) {
  return thread.lastCompletedAt ?? thread.createdAt;
}
