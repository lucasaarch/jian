import { create } from 'zustand';
import { thinkingStatus } from '../lib/chat/activity';

interface ActiveTurn {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  status: string;
  cancel: () => void;
}

interface TurnActivityState {
  active: ReadonlyMap<string, ActiveTurn>;
  begin: (
    gatewayId: string,
    agentId: string,
    conversationId: string | null,
    cancel: () => void,
  ) => string | null;
  attachConversation: (key: string, conversationId: string) => void;
  reportStatus: (key: string, status: string) => void;
  end: (key: string) => void;
}

export const useTurnActivityStore = create<TurnActivityState>()((set, get) => ({
  active: new Map(),
  begin(gatewayId, agentId, conversationId, cancel) {
    const key = `${gatewayId}:${agentId}:${conversationId ?? 'new'}`;
    const { active } = get();
    // A newly created conversation also has its original key until the stream ends.
    if (active.has(key) || findActiveTurn(active, gatewayId, agentId, conversationId)) {
      return null;
    }
    set({
      active: new Map(active).set(key, {
        gatewayId,
        agentId,
        conversationId,
        cancel,
        status: thinkingStatus,
      }),
    });
    return key;
  },
  reportStatus(key, status) {
    const { active } = get();
    const turn = active.get(key);
    if (turn && turn.status !== status)
      set({ active: new Map(active).set(key, { ...turn, status }) });
  },
  attachConversation(key, conversationId) {
    const { active } = get();
    const turn = active.get(key);
    if (turn && turn.conversationId !== conversationId) {
      set({ active: new Map(active).set(key, { ...turn, conversationId }) });
    }
  },
  end(key) {
    const active = new Map(get().active);
    if (active.delete(key)) set({ active });
  },
}));

function findActiveTurn(
  active: ReadonlyMap<string, ActiveTurn>,
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
): ActiveTurn | undefined {
  for (const turn of active.values()) {
    if (
      turn.gatewayId === gatewayId &&
      turn.agentId === agentId &&
      turn.conversationId === conversationId
    )
      return turn;
  }
}

export function useIsTurnActive(
  gatewayId: string,
  agentId: string | null,
  conversationId: string | null,
): boolean {
  return useTurnActivityStore(
    ({ active }) =>
      agentId !== null && Boolean(findActiveTurn(active, gatewayId, agentId, conversationId)),
  );
}

export function isNewConversationTurn(gatewayId: string, agentId: string, conversationId: string) {
  return (
    useTurnActivityStore.getState().active.get(`${gatewayId}:${agentId}:new`)?.conversationId ===
    conversationId
  );
}

export function cancelActiveTurn(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
) {
  const turn = findActiveTurn(
    useTurnActivityStore.getState().active,
    gatewayId,
    agentId,
    conversationId,
  );
  if (!turn) return false;
  turn.cancel();
  return true;
}
