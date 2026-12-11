import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AgentSelection {
  gatewayId: string;
  agentId: string;
}

interface WorkspaceSelection extends AgentSelection {
  conversationId: string | null;
}

interface AgentPreferences {
  expanded?: boolean;
  lastConversationId?: string;
}

type WorkspacePreferences = Record<string, Record<string, AgentPreferences>>;

interface WorkspaceState {
  selection: WorkspaceSelection | null;
  lastAgent: AgentSelection | null;
  preferences: WorkspacePreferences;
  restoreLastConversation: boolean;
  setRestoreLastConversation: (restore: boolean) => void;
  selectAgent: (agent: AgentSelection | null) => void;
  selectConversation: (conversation: WorkspaceSelection) => void;
  toggleAgentThreads: (gatewayId: string, agentId: string) => void;
  clearDeletedAgent: (gatewayId: string, agentId: string) => void;
  clearDeletedConversation: (gatewayId: string, agentId: string, conversationId: string) => void;
  clearDisconnectedGateway: (gatewayId: string) => void;
}

function sameAgent(a: AgentSelection | null, b: AgentSelection | null) {
  return a?.gatewayId === b?.gatewayId && a?.agentId === b?.agentId;
}

function withAgent(
  preferences: WorkspacePreferences,
  gatewayId: string,
  agentId: string,
  next?: AgentPreferences,
) {
  const agents = { ...preferences[gatewayId] };
  if (next?.lastConversationId || next?.expanded) agents[agentId] = next;
  else delete agents[agentId];
  const updated = { ...preferences };
  if (Object.keys(agents).length) updated[gatewayId] = agents;
  else delete updated[gatewayId];
  return updated;
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      selection: null,
      lastAgent: null,
      preferences: {},
      restoreLastConversation: true,
      setRestoreLastConversation: (restoreLastConversation) => set({ restoreLastConversation }),
      selectAgent: (agent) => {
        if (sameAgent(agent, get().selection)) return;
        set({ selection: agent ? { ...agent, conversationId: null } : null });
      },
      selectConversation: (selection) => {
        const { gatewayId, agentId, conversationId } = selection;
        const current = get();
        const preferences = current.preferences[gatewayId]?.[agentId];
        // An empty composer never replaces the last saved conversation.
        const rememberThread =
          conversationId !== null && conversationId !== preferences?.lastConversationId;
        const rememberAgent = !sameAgent(selection, current.lastAgent);
        if (
          !rememberThread &&
          !rememberAgent &&
          sameAgent(selection, current.selection) &&
          current.selection?.conversationId === conversationId
        )
          return;
        set({
          selection,
          lastAgent: rememberAgent ? { gatewayId, agentId } : current.lastAgent,
          preferences: rememberThread
            ? withAgent(current.preferences, gatewayId, agentId, {
                ...preferences,
                lastConversationId: conversationId,
              })
            : current.preferences,
        });
      },
      toggleAgentThreads: (gatewayId, agentId) =>
        set(({ preferences }) => {
          const agent = preferences[gatewayId]?.[agentId];
          return {
            preferences: withAgent(preferences, gatewayId, agentId, {
              ...agent,
              expanded: !agent?.expanded,
            }),
          };
        }),
      clearDeletedAgent: (gatewayId, agentId) =>
        set(({ selection, lastAgent, preferences }) => {
          const deleted = { gatewayId, agentId };
          return {
            selection: sameAgent(selection, deleted) ? null : selection,
            lastAgent: sameAgent(lastAgent, deleted) ? null : lastAgent,
            preferences: withAgent(preferences, gatewayId, agentId),
          };
        }),
      clearDeletedConversation: (gatewayId, agentId, conversationId) =>
        set(({ selection, preferences }) => {
          const agent = preferences[gatewayId]?.[agentId];
          return {
            selection:
              selection &&
              sameAgent(selection, { gatewayId, agentId }) &&
              selection.conversationId === conversationId
                ? { ...selection, conversationId: null }
                : selection,
            preferences:
              agent?.lastConversationId === conversationId
                ? withAgent(preferences, gatewayId, agentId, {
                    ...agent,
                    lastConversationId: undefined,
                  })
                : preferences,
          };
        }),
      clearDisconnectedGateway: (gatewayId) =>
        set(({ selection, lastAgent, preferences }) => {
          const next = { ...preferences };
          delete next[gatewayId];
          return {
            selection: selection?.gatewayId === gatewayId ? null : selection,
            lastAgent: lastAgent?.gatewayId === gatewayId ? null : lastAgent,
            preferences: next,
          };
        }),
    }),
    {
      name: 'jian-workspace',
      partialize: ({ lastAgent, preferences, restoreLastConversation }) => ({
        lastAgent,
        preferences,
        restoreLastConversation,
      }),
    },
  ),
);
