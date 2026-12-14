import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  type ChatSources,
  latestSourceChoices,
  type SourceChoice,
  sourceChoices,
} from '../lib/chat/recent-sources';

const empty: readonly SourceChoice[] = [];
const recentSources = create<{ byAgent: Record<string, SourceChoice[]> }>()(
  persist(() => ({ byAgent: {} }), { name: 'jian-recent-chat-sources' }),
);

export function useRecentSources(gatewayId: string, agentId: string) {
  const key = JSON.stringify([gatewayId, agentId]);
  return recentSources(({ byAgent }) => byAgent[key] ?? empty);
}

export function rememberSources(gatewayId: string, agentId: string, sources: ChatSources) {
  const key = JSON.stringify([gatewayId, agentId]);
  recentSources.setState(({ byAgent }) => ({
    byAgent: {
      ...byAgent,
      [key]: latestSourceChoices([...sourceChoices(sources), ...(byAgent[key] ?? [])]),
    },
  }));
}

export function forgetRecentSources(gatewayId: string, agentId: string) {
  const key = JSON.stringify([gatewayId, agentId]);
  recentSources.setState((state) => {
    if (!state.byAgent[key]) return state;
    const byAgent = { ...state.byAgent };
    delete byAgent[key];
    return { byAgent };
  });
}
