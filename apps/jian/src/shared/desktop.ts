import type { InspectorBrowserBridge } from './browser';
import type { GatewayCacheGroup } from './gateway-cache';

export const APP_URL = 'jian://app';
export const LOCAL_GATEWAY_ID = 'local';
export const LOCAL_GATEWAY_UNAVAILABLE_HEADER = 'x-jian-local-gateway-unavailable';

export type CloudAccountState =
  | { status: 'connected'; login: string }
  | { status: 'authorizing' }
  | { status: 'disconnected'; error?: string };

export type GatewayState = 'starting' | 'ready' | 'offline';
export type TrackpadScrollPhase = 'begin' | 'end' | 'cancel';

export type DesktopUpdateState =
  | { status: 'idle' | 'checking' | 'up-to-date' | 'unsupported' | 'error' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready'; version: string };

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

export interface DesktopPreferences {
  openAtLogin: boolean | null;
  notifyCompleted: boolean;
  notifyAttention: boolean;
  notificationsSupported: boolean;
}

export type DesktopPreference = 'openAtLogin' | 'notifyCompleted' | 'notifyAttention';

export interface NotificationTarget {
  gatewayId: string;
  agentId: string;
  conversationId: string;
}

export interface ConversationNotice extends NotificationTarget {
  status: 'completed' | 'waiting' | 'failed';
  viewing: boolean;
}

export interface McpOAuthResult {
  code: string;
  state: string;
  issuer?: string;
}

export interface DesktopBridge {
  browser?: InspectorBrowserBridge;
  mcpOAuth?: {
    prepare(): Promise<{ id: string; redirectUri: string }>;
    authorize(id: string, authorizationUrl: string): Promise<McpOAuthResult>;
    cancel(id: string): Promise<void>;
  };
  appVersion(): Promise<string>;
  appUpdateState(): Promise<DesktopUpdateState>;
  checkForAppUpdates(): Promise<void>;
  installAppUpdate(): Promise<void>;
  onAppUpdateStateChange(listener: (state: DesktopUpdateState) => void): () => void;
  preferences(): Promise<DesktopPreferences>;
  setPreference(key: DesktopPreference, checked: boolean): Promise<DesktopPreferences>;
  showConversationNotice(notice: ConversationNotice): Promise<void>;
  onConversationNoticeClick(listener: (target: NotificationTarget) => void): () => void;
  gatewayState(): Promise<GatewayState>;
  onGatewayStateChange(listener: (state: GatewayState) => void): () => void;
  restartGateway(): Promise<void>;
  openLocalGatewayLogs(): Promise<void>;
  listGateways(): Promise<GatewayConnection[]>;
  connectGateway(input: ConnectGatewayInput): Promise<GatewayConnection>;
  disconnectGateway(id: string): Promise<void>;
  onGatewaysChange(listener: (connections: GatewayConnection[]) => void): () => void;
  clearGatewayCache(id: string, groups: readonly GatewayCacheGroup[]): Promise<void>;
  pickChatFolders(): Promise<string[] | null>;
  openLink(url: string): Promise<void>;
  onTrackpadScrollPhase(listener: (phase: TrackpadScrollPhase) => void): () => void;
}
