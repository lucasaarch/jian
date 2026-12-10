import { create } from 'zustand';

interface ActiveTurn {
  agentId: string;
  conversationId: string | null;
}

interface TurnActivityState {
  active: ReadonlyMap<string, ActiveTurn>;
  begin: (agentId: string, conversationId: string | null) => string | null;
  attachConversation: (key: string, conversationId: string) => void;
  end: (key: string) => void;
}

export const useTurnActivityStore = create<TurnActivityState>()((set, get) => ({
  active: new Map(),
  begin(agentId, conversationId) {
    const key = `${agentId}:${conversationId ?? 'new'}`;
    const { active } = get();
    // A newly created conversation also has its original key until the stream ends.
    if (active.has(key) || hasActiveTurn(active, agentId, conversationId)) {
      return null;
    }
    set({ active: new Map(active).set(key, { agentId, conversationId }) });
    return key;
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

function hasActiveTurn(
  active: ReadonlyMap<string, ActiveTurn>,
  agentId: string,
  conversationId: string | null,
): boolean {
  for (const turn of active.values()) {
    if (turn.agentId === agentId && turn.conversationId === conversationId) return true;
  }
  return false;
}

export function useIsTurnActive(agentId: string | null, conversationId: string | null): boolean {
  return useTurnActivityStore(
    ({ active }) => agentId !== null && hasActiveTurn(active, agentId, conversationId),
  );
}
