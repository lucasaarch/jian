export const APP_URL = 'jian://app';
export const CODEX_LOGIN_URL = 'https://auth.openai.com/codex/device';

export type GatewayState = 'starting' | 'ready' | 'offline';

export interface DesktopBridge {
  gatewayState(): Promise<GatewayState>;
  restartGateway(): Promise<void>;
  openCodexLogin(): Promise<void>;
  openLink(url: string): Promise<void>;
}
