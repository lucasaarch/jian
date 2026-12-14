import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type AgentSection,
  type WorkspacePlace,
  workspacePlaceKey,
} from '../../lib/workspace/places';
import type { ConversationIdentity } from '../../stores/conversationReadStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useConversationReadState } from './useConversationReadState';
import { useWorkspaceAgents, type WorkspaceAgent } from './useWorkspaceAgents';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';

export function useWorkspaceShell(active: boolean) {
  const gateways = useWorkspaceAgents();
  const [composerFocus, setComposerFocus] = useState(0);
  const navigation = useWorkspaceNavigation();
  const { place, go } = navigation;
  const [example, setExample] = useState<{ place: WorkspacePlace; prompt: string }>();
  if (example && example.place !== place) setExample(undefined);
  const lastAgent = useWorkspaceStore((state) => state.lastAgent);
  const agentPage = place.kind === 'agent-page';
  const preferred =
    place.kind === 'agent' || agentPage ? place : place.kind === 'agents' ? lastAgent : null;
  const rememberedThread = useWorkspaceStore((state) =>
    preferred && state.restoreLastConversation
      ? state.preferences[preferred.gatewayId]?.[preferred.agentId]?.lastConversationId
      : undefined,
  );
  const writableGateways = gateways
    .filter(({ canCreate }) => canCreate)
    .map(({ connection }) => connection);
  const preferredGateway = gateways.find(
    ({ connection }) => connection.id === preferred?.gatewayId,
  );
  const preferredAgent = preferredGateway?.agents.find(({ id }) => id === preferred?.agentId);
  const restoring = Boolean(
    preferred &&
      !preferredAgent &&
      (!gateways.length || preferredGateway?.pending || preferredGateway?.status === 'connecting'),
  );
  const selected =
    preferredAgent ??
    (!restoring && (place.kind === 'agent' || place.kind === 'agents')
      ? gateways.find(({ agents }) => agents.length)?.agents[0]
      : undefined);
  const conversationId =
    preferredAgent && !agentPage
      ? ((place.kind === 'agent' ? place.conversationId : rememberedThread) ?? null)
      : null;
  // A temporarily unavailable gateway must not lose the last place to a local fallback.
  const keepLastAgent =
    !preferredAgent && Boolean(preferredGateway?.status === 'offline' || preferredGateway?.retry);
  const gatewayId = selected?.gatewayId;
  const agentId = selected?.id;
  const carriedFromNewChat = useRef<ConversationIdentity>(undefined);
  useConversationReadState(
    active && !agentPage ? gatewayId : undefined,
    agentId,
    conversationId,
    carriedFromNewChat,
  );

  useEffect(() => {
    if (!active) return;
    const workspace = useWorkspaceStore.getState();
    if (agentPage) workspace.selectAgent(null);
    else if (gatewayId && agentId && !keepLastAgent)
      workspace.selectConversation({ gatewayId, agentId, conversationId });
    else if (gatewayId && agentId) workspace.selectAgent({ gatewayId, agentId });
    else workspace.selectAgent(null);
  }, [active, gatewayId, agentId, conversationId, keepLastAgent, agentPage]);

  const openAgent = useCallback(
    (gateway: string, agent: string, conversation?: string) => {
      carriedFromNewChat.current = undefined;
      go({ kind: 'agent', gatewayId: gateway, agentId: agent, conversationId: conversation });
    },
    [go],
  );
  const onOpenPage = useCallback(
    (agent: WorkspaceAgent, section: AgentSection) =>
      go({ kind: 'agent-page', gatewayId: agent.gatewayId, agentId: agent.id, section }),
    [go],
  );
  const onSelect = useCallback(
    (agent: WorkspaceAgent) => {
      const thread =
        useWorkspaceStore.getState().preferences[agent.gatewayId]?.[agent.id]?.lastConversationId;
      openAgent(agent.gatewayId, agent.id, thread);
    },
    [openAgent],
  );
  const onNewChat = useCallback(
    (agent: WorkspaceAgent) => {
      openAgent(agent.gatewayId, agent.id);
      setComposerFocus((current) => current + 1);
    },
    [openAgent],
  );
  const startPluginExample = (agent: WorkspaceAgent, prompt: string) => {
    const target = { kind: 'agent', gatewayId: agent.gatewayId, agentId: agent.id } as const;
    carriedFromNewChat.current = undefined;
    setExample({ place: target, prompt });
    setComposerFocus((current) => current + 1);
    go(target);
  };
  const switchChatGateway = (gatewayId: string, agentId: string, draft: string) => {
    const target = { kind: 'agent', gatewayId, agentId } as const;
    carriedFromNewChat.current = undefined;
    if (draft) setExample({ place: target, prompt: draft });
    setComposerFocus((current) => current + 1);
    go(target);
  };
  const localAgents = gateways.find(({ connection }) => connection.kind === 'local');
  const activeAgent =
    selected ??
    gateways
      .find(({ connection }) => connection.id === lastAgent?.gatewayId)
      ?.agents.find(({ id }) => id === lastAgent?.agentId);
  const openConversation = useCallback(
    (id: string | null, fromNewChat = false) => {
      if (gatewayId && agentId) {
        carriedFromNewChat.current =
          id && fromNewChat ? { gatewayId, agentId, conversationId: id } : undefined;
        go(
          { kind: 'agent', gatewayId, agentId, conversationId: id ?? undefined },
          place,
          Boolean(id && fromNewChat),
        );
      }
    },
    [gatewayId, agentId, go, place],
  );

  useEffect(() => {
    if (!active) return;
    return window.jian?.onConversationNoticeClick?.(({ gatewayId, agentId, conversationId }) => {
      openAgent(gatewayId, agentId, conversationId);
    });
  }, [active, openAgent]);

  // Resolve the initial Agents route to the actual agent, so choosing it again keeps the same page.
  const resolvedPlace =
    !agentPage && selected
      ? {
          kind: 'agent' as const,
          gatewayId: selected.gatewayId,
          agentId: selected.id,
          conversationId: conversationId ?? undefined,
        }
      : place;
  const placeKey = workspacePlaceKey(resolvedPlace);
  const [page, setPage] = useState({ place, placeKey, version: 0 });
  let view = page.version;
  if (page.place !== place || page.placeKey !== placeKey) {
    // Saving the first turn gives the current page an address without replacing its view.
    if (page.placeKey !== placeKey && navigation.continuedFrom !== page.place) view++;
    setPage({ place, placeKey, version: view });
  }

  return {
    navigation,
    selected,
    conversationId,
    composerFocus: conversationId === null ? composerFocus : 0,
    openConversation,
    initialDraft:
      selected && conversationId === null && example?.place === place ? example.prompt : undefined,
    startPluginExample,
    switchChatGateway,
    localAgents: localAgents?.agents ?? [],
    localAgentsPending: localAgents?.pending ?? false,
    openAgent,
    newChat: activeAgent ? () => onNewChat(activeAgent) : undefined,
    writableGateways,
    agentsPending: restoring || gateways.some(({ pending }) => pending),
    view: placeKey,
    pageView: String(view),
    agentList: {
      gateways,
      selected,
      conversationId,
      onOpenThread: openAgent,
      onOpenPage,
      onSelect,
      onNewChat,
    },
  };
}

export type WorkspaceShellModel = ReturnType<typeof useWorkspaceShell>;
