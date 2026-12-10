export const GATEWAY_CACHE_HEADER = 'x-jian-cache';

export const gatewayCacheGroups = [
  'catalog',
  'agents',
  'providers',
  'models',
  'conversations',
  'usage',
] as const;

export type GatewayCacheGroup = (typeof gatewayCacheGroups)[number];

export const gatewayDeletionGroups: Record<
  'agents' | 'providers' | 'conversations',
  readonly GatewayCacheGroup[]
> = {
  agents: ['catalog', 'agents', 'conversations', 'usage'],
  providers: ['catalog', 'providers', 'models'],
  conversations: ['conversations', 'usage'],
};
