import {
  type BrowserAction,
  browserScopeKey,
  type InspectorBrowserBridge,
} from '../../../shared/browser';
import type { DesktopBridge } from '../../../shared/desktop';

export const browserActions: BrowserAction[] = [];
export const cookieImports: Array<{ hostname?: string; scope: string; source: string }> = [];

export const browserFixture: InspectorBrowserBridge = {
  control: async () => ({ result: 'Ready' }),
  cancelControl: () => {},
  show: async (scope) => ({
    key: browserScopeKey(scope),
    tabs: [
      { id: 'saved-tab', url: 'https://example.com/', title: 'Example' },
      { id: 'blank-tab', url: '', title: '' },
    ],
    activeId: 'blank-tab',
    loading: false,
    canBack: false,
    canForward: false,
    favorite: false,
    favorites: [],
    recents: [],
  }),
  action: async (_key, action) => {
    browserActions.push(action);
  },
  layout: () => {},
  snapshot: async () => null,
  cookieSources: async () => [{ id: 'chrome', name: 'Chrome' }],
  importCookies: async (scope, source, hostname) => {
    cookieImports.push({
      scope: browserScopeKey(scope),
      source,
      ...(hostname ? { hostname } : {}),
    });
    return { imported: 2, skipped: 0 };
  },
  onChanged: () => () => {},
  onShortcut: () => () => {},
};

export function installBrowserFixture() {
  const original = Object.getOwnPropertyDescriptor(window, 'jian');
  Object.defineProperty(window, 'jian', {
    configurable: true,
    value: {
      ...window.jian,
      browser: browserFixture,
      onTrackpadScrollPhase: () => () => {},
      appVersion: async () => '2.0.0',
      preferences: async () => ({
        openAtLogin: false,
        notificationsSupported: false,
        notifyCompleted: false,
        notifyAttention: false,
      }),
    } satisfies Pick<
      DesktopBridge,
      'browser' | 'appVersion' | 'preferences' | 'onTrackpadScrollPhase'
    >,
  });
  return () => {
    if (original) Object.defineProperty(window, 'jian', original);
    else Reflect.deleteProperty(window, 'jian');
  };
}
