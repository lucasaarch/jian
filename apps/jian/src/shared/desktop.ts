import type { GatewayCacheGroup } from './gateway-cache';

export const APP_URL = 'jian://app';
export const LOCAL_GATEWAY_ID = 'local';

export type GatewayState = 'starting' | 'ready' | 'offline';
export type TrackpadScrollPhase = 'begin' | 'end' | 'cancel';

export interface GatewayConnection {
  id: string;
  kind: 'local' | 'remote';
  name: string;
  url?: string;
}

export interface ConnectGatewayInput {
  url: string;
  token: string;
  name?: string;
}

export interface DesktopBridge {
  gatewayState(): Promise<GatewayState>;
  onGatewayStateChange(listener: (state: GatewayState) => void): () => void;
  restartGateway(): Promise<void>;
  listGateways(): Promise<GatewayConnection[]>;
  connectGateway(input: ConnectGatewayInput): Promise<GatewayConnection>;
  disconnectGateway(id: string): Promise<void>;
  onGatewaysChange(listener: (connections: GatewayConnection[]) => void): () => void;
  clearGatewayCache(id: string, groups: readonly GatewayCacheGroup[]): Promise<void>;
  openLink(url: string): Promise<void>;
  onTrackpadScrollPhase(listener: (phase: TrackpadScrollPhase) => void): () => void;
}
