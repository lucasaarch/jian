export const APP_URL = 'jian://app';

export type GatewayState = 'starting' | 'ready' | 'offline';

export interface DesktopBridge {
  gatewayState(): Promise<GatewayState>;
  onGatewayStateChange(listener: (state: GatewayState) => void): () => void;
  restartGateway(): Promise<void>;
  openLink(url: string): Promise<void>;
}
