import { create } from 'zustand';

interface WorkspaceState {
  agentId: string | null;
  conversationId: string | null;
  selectAgent: (agentId: string | null) => void;
  selectConversation: (agentId: string, conversationId: string | null) => void;
  clearDeletedAgent: (agentId: string) => void;
  clearDeletedConversation: (agentId: string, conversationId: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  agentId: null,
  conversationId: null,
  selectAgent: (agentId) =>
    set((state) => (state.agentId === agentId ? state : { agentId, conversationId: null })),
  selectConversation: (agentId, conversationId) => set({ agentId, conversationId }),
  clearDeletedAgent: (agentId) =>
    set((state) => (state.agentId === agentId ? { agentId: null, conversationId: null } : state)),
  clearDeletedConversation: (agentId, conversationId) =>
    set((state) =>
      state.agentId === agentId && state.conversationId === conversationId
        ? { conversationId: null }
        : state,
    ),
}));
