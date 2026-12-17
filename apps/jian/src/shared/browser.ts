import type { AnswerBrowserRequestData, LlmStreamEvent } from '@jian/protocol';

export type BrowserRequest = Extract<LlmStreamEvent, { type: 'browser-request' }>;
export type InspectorCommand = BrowserRequest['command'];
export type InspectorReply = AnswerBrowserRequestData['body']['reply'];

export interface BrowserScope {
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
}

export type CookieSourceId = 'chrome' | 'safari';
export type CookieSource = { id: CookieSourceId; name: string };
export type CookieImportResult = { imported: number; skipped: number };

export const browserProfileKey = ({ gatewayId, agentId }: BrowserScope) =>
  JSON.stringify([gatewayId, agentId]);

export const browserScopeKey = ({ gatewayId, agentId, conversationId }: BrowserScope) =>
  JSON.stringify([gatewayId, agentId, conversationId]);

export interface BrowserPlace {
  url: string;
  title: string;
  favicon?: string;
}

export interface BrowserTab extends BrowserPlace {
  id: string;
}

export interface BrowserState {
  key: string;
  tabs: BrowserTab[];
  activeId?: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  error?: string;
  favorite: boolean;
  favorites: BrowserPlace[];
  recents: BrowserPlace[];
}

export type BrowserBounds = { x: number; y: number; width: number; height: number };

export type BrowserCommand = 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop';
export type BrowserData = 'history' | 'cookies' | 'cache';

export type BrowserAction =
  | { type: 'new-tab' | 'ensure-tab' }
  | { type: 'select' | 'close'; tabId: string }
  | { type: 'navigate'; address: string }
  | { type: 'command'; command: BrowserCommand }
  | { type: 'favorite'; place: BrowserPlace; on: boolean }
  | { type: 'forget'; url: string }
  | { type: 'clear'; data: BrowserData }
  | { type: 'copy-image' | 'open-external' };

export interface BrowserShortcut {
  key: string;
  shift: boolean;
}

export interface InspectorBrowserBridge {
  control(key: string, requestId: string, command: InspectorCommand): Promise<InspectorReply>;
  cancelControl(requestId: string): void;
  show(scope: BrowserScope, adoptDraft: boolean): Promise<BrowserState>;
  action(key: string, action: BrowserAction): Promise<void>;
  layout(key: string, tabId: string, bounds: BrowserBounds | null): void;
  snapshot(key: string, tabId: string): Promise<string | null>;
  cookieSources(): Promise<CookieSource[]>;
  importCookies(
    scope: BrowserScope,
    source: CookieSourceId,
    hostname?: string,
  ): Promise<CookieImportResult>;
  onChanged(listener: (state: BrowserState) => void): () => void;
  onShortcut(listener: (shortcut: BrowserShortcut) => void): () => void;
}
