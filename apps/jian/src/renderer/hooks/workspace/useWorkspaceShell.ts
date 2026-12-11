import { useCallback, useEffect, useState } from 'react';
import { mac } from '../../lib/window/platform';
import { workspacePlaceKey } from '../../lib/workspace/places';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useWorkspaceAgents, type WorkspaceAgent } from './useWorkspaceAgents';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';

export function useWorkspaceShell(active: boolean) {
  const gateways = useWorkspaceAgents();
  const [composerFocus, setComposerFocus] = useState(0);
  const navigation = useWorkspaceNavigation();
  const { place, go } = navigation;
  const writableGateways = gateways
    .filter(({ canCreate }) => canCreate)
    .map(({ connection }) => connection);
  const hasAgent = place.kind === 'agent';
  const selected =
    (hasAgent
      ? gateways
          .find(({ connection }) => connection.id === place.gatewayId)
          ?.agents.find(({ id }) => id === place.agentId)
      : undefined) ??
    (hasAgent || place.kind === 'agents'
      ? gateways.find(({ agents }) => agents.length)?.agents[0]
      : undefined);
  const conversationId =
    place.kind === 'agent' &&
    selected?.id === place.agentId &&
    selected.gatewayId === place.gatewayId
      ? (place.conversationId ?? null)
      : null;
  const gatewayId = selected?.gatewayId;
  const agentId = selected?.id;

  useEffect(() => {
    const workspace = useWorkspaceStore.getState();
    if (gatewayId && agentId) workspace.selectConversation({ gatewayId, agentId, conversationId });
    else workspace.selectAgent(null);
  }, [gatewayId, agentId, conversationId]);

  const openAgent = useCallback(
    (gateway: string, agent: string, conversation?: string) =>
      go({ kind: 'agent', gatewayId: gateway, agentId: agent, conversationId: conversation }),
    [go],
  );
  const onSelect = useCallback(
    (agent: WorkspaceAgent) => openAgent(agent.gatewayId, agent.id),
    [openAgent],
  );
  const onNewChat = useCallback(
    (agent: WorkspaceAgent) => {
      openAgent(agent.gatewayId, agent.id);
      setComposerFocus((current) => current + 1);
    },
    [openAgent],
  );
  const openConversation = useCallback(
    (id: string | null) => {
      if (gatewayId && agentId) {
        go({ kind: 'agent', gatewayId, agentId, conversationId: id ?? undefined }, place);
      }
    },
    [gatewayId, agentId, go, place],
  );

  useEffect(() => {
    if (!active) return;
    function openSettings(event: KeyboardEvent) {
      if (
        (mac ? event.metaKey : event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === ','
      ) {
        event.preventDefault();
        go({ kind: 'settings', section: 'general' });
      }
    }
    window.addEventListener('keydown', openSettings);
    return () => window.removeEventListener('keydown', openSettings);
  }, [active, go]);

  // Resolve the initial Agents route to the actual agent, so choosing it again keeps the same page.
  const resolvedPlace = selected
    ? {
        kind: 'agent' as const,
        gatewayId: selected.gatewayId,
        agentId: selected.id,
        conversationId: conversationId ?? undefined,
      }
    : place;
  const title = selected?.name ?? (place.kind === 'settings' ? 'Settings' : '');

  return {
    navigation,
    selected,
    conversationId,
    composerFocus: conversationId === null ? composerFocus : 0,
    openConversation,
    openAgent,
    writableGateways,
    agentsPending: gateways.some(({ pending }) => pending),
    view: workspacePlaceKey(resolvedPlace),
    title,
    agentList: {
      gateways,
      selected,
      conversationId,
      onOpenThread: openAgent,
      onSelect,
      onNewChat,
    },
  };
}

export type WorkspaceShellModel = ReturnType<typeof useWorkspaceShell>;
