import { type GatewayCacheGroup, gatewayDeletionGroups } from '../shared/gateway-cache';

const cachePaths: readonly [RegExp, GatewayCacheGroup][] = [
  [/^\/v1\/catalog$/, 'catalog'],
  [/^\/v1\/agents(?:\/[^/]+)?$/, 'agents'],
  [/^\/v1\/providers$/, 'providers'],
  [/^\/v1\/llm\/(?:models|image-models)$/, 'models'],
  [/^\/v1\/llm\/usage$/, 'usage'],
  [/^\/v1\/llm\/agents\/[^/]+\/conversations(?:\/(?!stream$)[^/]+)?$/, 'conversations'],
];

export function gatewayCacheGroup(path: string): GatewayCacheGroup | undefined {
  return cachePaths.find(([pattern]) => pattern.test(path))?.[1];
}

export function deletedGatewayCacheGroups(path: string): readonly GatewayCacheGroup[] | undefined {
  if (/^\/v1\/providers\/[^/]+$/.test(path)) return gatewayDeletionGroups.providers;
  if (/^\/v1\/agents\/[^/]+$/.test(path)) return gatewayDeletionGroups.agents;
  if (gatewayCacheGroup(path) === 'conversations') return gatewayDeletionGroups.conversations;
}

// Successful provider mutations can change which models the saved account may use.
export function providerCacheChanges(path: string, method: string) {
  if (method === 'PATCH' && /^\/v1\/providers\/[^/]+$/.test(path))
    return gatewayDeletionGroups.providers;
  if (method === 'POST' && /^\/v1\/providers(?:\/[^/]+\/(?:activate|reconnect))?$/.test(path))
    return gatewayDeletionGroups.providers;
}
