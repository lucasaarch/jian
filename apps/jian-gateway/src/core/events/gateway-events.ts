export const gatewayEventResources = [
  'agents',
  'providers',
  'conversations',
  'usage',
  'memories',
] as const;
export const gatewayEventActions = ['created', 'updated', 'deleted'] as const;
export const gatewayRunNotices = ['completed', 'waiting', 'failed'] as const;

export type GatewayChangeEvent = {
  type: 'change';
  cursor: string;
  resource: (typeof gatewayEventResources)[number];
  action: (typeof gatewayEventActions)[number];
  id?: string;
  agentId?: string;
  notice?: (typeof gatewayRunNotices)[number];
};

export type GatewayEvent = GatewayChangeEvent | { type: 'ready' | 'reset'; cursor: string };

export interface GatewayEventRepository {
  read(
    tenantId: string,
    after?: string,
    through?: string,
  ): Promise<{ highWater: string; replayFloor: string; changes: GatewayChangeEvent[] }>;
  subscribe(tenantId: string, wake: () => void): () => void;
}
