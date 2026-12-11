import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const empty: readonly string[] = [];
export const conversationPinKey = (gatewayId: string, agentId: string) =>
  JSON.stringify([gatewayId, agentId]);
const pinStore = create<{ byAgent: Record<string, string[]> }>()(
  persist(() => ({ byAgent: {} }), { name: 'jian-conversation-pins' }),
);

export function useConversationPins(gatewayId: string, agentId: string) {
  const key = conversationPinKey(gatewayId, agentId);
  return pinStore(({ byAgent }) => byAgent[key] ?? empty);
}

export function usePinnedConversations() {
  return pinStore(({ byAgent }) => byAgent);
}

export function toggleConversationPin(gatewayId: string, agentId: string, conversationId: string) {
  const key = conversationPinKey(gatewayId, agentId);
  pinStore.setState(({ byAgent }) => {
    const current = byAgent[key] ?? empty;
    return withPins(
      byAgent,
      key,
      current.includes(conversationId)
        ? current.filter((id) => id !== conversationId)
        : [conversationId, ...current],
    );
  });
}

export function clearConversationPins(gatewayId: string, agentId: string, conversationId?: string) {
  const key = conversationPinKey(gatewayId, agentId);
  if (!pinStore.getState().byAgent[key]) return;
  pinStore.setState(({ byAgent }) =>
    withPins(
      byAgent,
      key,
      conversationId ? (byAgent[key] ?? empty).filter((id) => id !== conversationId) : [],
    ),
  );
}

function withPins(byAgent: Record<string, string[]>, key: string, pins: string[]) {
  const next = { ...byAgent };
  if (pins.length) next[key] = pins;
  else delete next[key];
  return { byAgent: next };
}
