import type { QueryClient } from '@tanstack/react-query';
import { preloadCatalog } from '../../api/catalog';
import type { GatewayResource } from '../../api/gateway-events';

type CatalogResource = Exclude<GatewayResource, 'memories' | 'artifacts'>;

import { agentsKey } from '../../queries/agents';
import { conversationsKey } from '../../queries/conversations';
import { gatewayKey } from '../../queries/gateway';
import { gatewayDefaultsKey } from '../../queries/gateway-defaults';
import { invalidateModels, usageKey } from '../../queries/llm';
import { providersKey } from '../../queries/providers';
import { useGatewaysStore } from '../../stores/gatewaysStore';

const MAX_CONCURRENT_REFRESHES = 3;
const REFRESH_BATCH_MS = 50;

export const gatewayResources: readonly CatalogResource[] = [
  'agents',
  'providers',
  'conversations',
  'usage',
  'defaults',
];

export function createRefreshQueue(
  client: QueryClient,
  getSignal: (id: string) => AbortSignal | undefined,
) {
  const queued = new Map<string, Set<CatalogResource>>();
  const running = new Set<string>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule(id: string, resources: readonly CatalogResource[]) {
    if (stopped) return;
    const pending = queued.get(id) ?? new Set();
    for (const resource of resources) pending.add(resource);
    queued.set(id, pending);
    timer ??= setTimeout(drain, REFRESH_BATCH_MS);
  }

  function drain() {
    timer = undefined;
    if (stopped) return;

    for (const [id, resources] of queued) {
      if (running.size >= MAX_CONCURRENT_REFRESHES) return;
      if (running.has(id)) continue;
      queued.delete(id);
      const signal = getSignal(id);
      if (!signal || signal.aborted) continue;

      running.add(id);
      void refresh(client, id, resources, signal).finally(() => {
        running.delete(id);
        if (!stopped && !timer && queued.size > 0) drain();
      });
    }
  }

  return {
    schedule,
    drop: (id: string) => queued.delete(id),
    dispose() {
      stopped = true;
      clearTimeout(timer);
      queued.clear();
    },
  };
}

async function refresh(
  client: QueryClient,
  gatewayId: string,
  resources: Set<CatalogResource>,
  signal: AbortSignal,
) {
  const invalidations = [];
  if (resources.size === gatewayResources.length) {
    invalidations.push(client.invalidateQueries({ queryKey: gatewayKey(gatewayId) }));
  } else {
    if (resources.has('agents')) {
      invalidations.push(client.invalidateQueries({ queryKey: agentsKey(gatewayId) }));
    }
    if (resources.has('providers')) {
      invalidations.push(
        client.invalidateQueries({ queryKey: providersKey(gatewayId) }),
        invalidateModels(client, gatewayId),
      );
    }
    if (resources.has('conversations')) {
      invalidations.push(client.invalidateQueries({ queryKey: conversationsKey(gatewayId) }));
    }
    if (resources.has('usage')) {
      invalidations.push(client.invalidateQueries({ queryKey: usageKey(gatewayId) }));
    }
    if (resources.has('defaults')) {
      invalidations.push(client.invalidateQueries({ queryKey: gatewayDefaultsKey(gatewayId) }));
    }
  }

  if (resources.has('agents') || resources.has('providers')) {
    // Keep the quick snapshot independent of potentially slow active detail queries.
    invalidations.push(
      preloadCatalog(gatewayId, signal).then((saved) => {
        if (saved && !signal.aborted) useGatewaysStore.getState().setCachedCatalog(gatewayId, true);
      }),
    );
  }

  await Promise.allSettled(invalidations);
}
