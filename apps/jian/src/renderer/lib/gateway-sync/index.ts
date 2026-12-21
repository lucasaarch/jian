import type { QueryClient } from '@tanstack/react-query';
import {
  type DesktopBridge,
  type GatewayConnection,
  LOCAL_GATEWAY_ID,
} from '../../../shared/desktop';
import { gatewayDeletionGroups } from '../../../shared/gateway-cache';
import { hasCachedCatalog } from '../../api/catalog';
import { conversationArtifactsKey } from '../../queries/artifacts';
import {
  refreshConversationQueries,
  removeAgentConversations,
  removeConversation,
} from '../../queries/conversations';
import { gatewayKey } from '../../queries/gateway';
import { memoriesKey } from '../../queries/memories';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { isNewConversationTurn } from '../../stores/turnActivityStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { focusConversationArtifacts } from '../artifact-events';
import { createRefreshQueue, gatewayResources } from './catalog';
import { followGateway } from './feed';

export function startGatewaySync(bridge: DesktopBridge, client: QueryClient): () => void {
  const feeds = new Map<string, AbortController>();
  const store = useGatewaysStore.getState();
  const refresh = createRefreshQueue(client, (id) => feeds.get(id)?.signal);
  let disposed = false;
  let receivedChange = false;

  const unsubscribeConnections = bridge.onGatewaysChange((connections) => {
    receivedChange = true;
    reconcile(connections);
  });

  void bridge
    .listGateways()
    .then((connections) => {
      if (!receivedChange) reconcile(connections);
    })
    .catch(() => {});

  function reconcile(connections: GatewayConnection[]) {
    if (disposed) return;
    const ids = new Set(connections.map(({ id }) => id));
    store.setConnections(connections);

    for (const [id, feed] of feeds) {
      if (ids.has(id)) continue;
      feed.abort();
      feeds.delete(id);
      refresh.drop(id);
      client.removeQueries({ queryKey: gatewayKey(id) });
      useWorkspaceStore.getState().clearDisconnectedGateway(id);
    }

    for (const { id } of connections) {
      if (feeds.has(id)) continue;
      const feed = new AbortController();
      feeds.set(id, feed);
      void hasCachedCatalog(id, feed.signal)
        .then((saved) => {
          if (saved && !feed.signal.aborted) store.setCachedCatalog(id, true);
        })
        .catch(() => {});

      void followGateway({
        id,
        signal: feed.signal,
        local: id === LOCAL_GATEWAY_ID ? bridge : undefined,
        setStatus(status) {
          if (feed.signal.aborted) return;
          store.setStatus(id, status);
          if (status === 'unauthorized') {
            store.setCachedCatalog(id, false);
            client.removeQueries({ queryKey: gatewayKey(id) });
          }
        },
        async onEvent(event, live) {
          if (event.type !== 'change') {
            // The Desktop cache survives Gateway restarts and can hold stale model limits.
            if (event.type === 'reset' || event.type === 'ready')
              await bridge.clearGatewayCache(id, ['models']).catch(() => {});
            if (feed.signal.aborted) return;
            refresh.schedule(id, gatewayResources);
            return;
          }

          if (
            live &&
            event.resource === 'conversations' &&
            event.notice &&
            event.id &&
            event.agentId
          ) {
            const { selection } = useWorkspaceStore.getState();
            void bridge
              .showConversationNotice({
                gatewayId: id,
                agentId: event.agentId,
                conversationId: event.id,
                status: event.notice,
                viewing:
                  selection?.gatewayId === id &&
                  selection.agentId === event.agentId &&
                  (selection.conversationId === event.id ||
                    (selection.conversationId === null &&
                      isNewConversationTurn(id, event.agentId, event.id))),
              })
              .catch(() => {});
          }

          if (event.resource === 'memories') {
            if (!feed.signal.aborted)
              void client.invalidateQueries({ queryKey: memoriesKey(id, event.agentId) });
            return;
          }
          if (event.resource === 'conversations' && event.conversationId) {
            if (!feed.signal.aborted && event.agentId) {
              void client.invalidateQueries({
                queryKey: conversationArtifactsKey(id, event.agentId, event.conversationId),
              });
              if (live && event.focusArtifact && event.artifactId)
                focusConversationArtifacts({
                  gatewayId: id,
                  agentId: event.agentId,
                  conversationId: event.conversationId,
                  artifactId: event.artifactId,
                });
            }
            return;
          }
          if (event.resource === 'artifacts') {
            const legacyConversationId =
              'conversationId' in event && typeof event.conversationId === 'string'
                ? event.conversationId
                : undefined;
            if (!feed.signal.aborted && event.agentId && event.id) {
              void client.invalidateQueries({
                queryKey: conversationArtifactsKey(
                  id,
                  event.agentId,
                  legacyConversationId ?? event.id,
                ),
              });
              if (live && event.focusArtifact && legacyConversationId)
                focusConversationArtifacts({
                  gatewayId: id,
                  agentId: event.agentId,
                  conversationId: legacyConversationId,
                  artifactId: event.id,
                });
            }
            return;
          }
          if (event.resource === 'defaults') {
            if (!feed.signal.aborted) refresh.schedule(id, ['defaults']);
            return;
          }

          if (event.resource === 'providers' && event.action !== 'deleted') {
            await bridge.clearGatewayCache(id, gatewayDeletionGroups.providers).catch(() => {});
          }

          if (event.action === 'deleted' && event.id) {
            if (event.resource === 'agents') {
              useWorkspaceStore.getState().clearDeletedAgent(id, event.id);
              removeAgentConversations(client, id, event.id);
              client.removeQueries({ queryKey: memoriesKey(id, event.id) });
            }
            if (event.resource === 'conversations' && event.agentId) {
              removeConversation(client, id, event.agentId, event.id);
            }
            if (event.resource !== 'usage') {
              await bridge
                .clearGatewayCache(id, gatewayDeletionGroups[event.resource])
                .catch(() => {});
              if (event.resource !== 'conversations' && !feed.signal.aborted) {
                store.setCachedCatalog(id, false);
              }
            }
          }

          if (feed.signal.aborted) return;
          if (live && event.resource === 'conversations' && event.agentId && event.id) {
            // Titles can arrive after completion, while a transcript refresh is still pending.
            void refreshConversationQueries(client, id, event.agentId, event.id);
          } else {
            // Keep replays coalesced instead of restarting a request for each retained event.
            refresh.schedule(id, [event.resource]);
          }
        },
      });
    }
  }

  return () => {
    disposed = true;
    unsubscribeConnections();
    refresh.dispose();
    for (const [id, feed] of feeds) {
      feed.abort();
      void client.cancelQueries({ queryKey: gatewayKey(id) });
    }
    feeds.clear();
  };
}
