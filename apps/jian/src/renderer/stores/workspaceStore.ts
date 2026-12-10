import { create } from 'zustand';

interface AgentSelection {
  gatewayId: string;
  agentId: string;
}

interface WorkspaceSelection extends AgentSelection {
  conversationId: string | null;
}

interface WorkspaceState {
  selection: WorkspaceSelection | null;
  selectAgent: (agent: AgentSelection | null) => void;
  selectConversation: (conversation: WorkspaceSelection) => void;
  clearDeletedAgent: (gatewayId: string, agentId: string) => void;
  clearDeletedConversation: (gatewayId: string, agentId: string, conversationId: string) => void;
  clearDisconnectedGateway: (gatewayId: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  selection: null,
  selectAgent: (agent) =>
    set((state) => {
      if (
        agent?.gatewayId === state.selection?.gatewayId &&
        agent?.agentId === state.selection?.agentId
      ) {
        return state;
      }
      return { selection: agent ? { ...agent, conversationId: null } : null };
    }),
  selectConversation: (selection) => set({ selection }),
  clearDeletedAgent: (gatewayId, agentId) =>
    set((state) =>
      state.selection?.gatewayId === gatewayId && state.selection.agentId === agentId
        ? { selection: null }
        : state,
    ),
  clearDeletedConversation: (gatewayId, agentId, conversationId) =>
    set((state) =>
      state.selection?.gatewayId === gatewayId &&
      state.selection.agentId === agentId &&
      state.selection.conversationId === conversationId
        ? { selection: { ...state.selection, conversationId: null } }
        : state,
    ),
  clearDisconnectedGateway: (gatewayId) =>
    set((state) => (state.selection?.gatewayId === gatewayId ? { selection: null } : state)),
}));
