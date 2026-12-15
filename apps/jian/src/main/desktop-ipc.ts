import { mkdir } from 'node:fs/promises';
import {
  app,
  type BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  shell,
} from 'electron';
import { type GatewayConnection, type GatewayState, LOCAL_GATEWAY_ID } from '../shared/desktop';
import { gatewayCacheGroups } from '../shared/gateway-cache';
import type { InspectorBrowser } from './browser/inspector-browser';
import { registerBrowserIpc } from './browser/ipc';
import { ConversationNotices, isConversationNotice } from './conversation-notices';
import { DesktopSettings } from './desktop-preferences';
import type { GatewayDiskCache } from './gateway-cache';
import type { GatewayRegistry } from './gateway-registry';

interface DesktopIpcOptions {
  getWindow: () => BrowserWindow | undefined;
  getGatewayState: () => GatewayState;
  restartGateway: () => Promise<void> | undefined;
  gateways: GatewayRegistry;
  cache: GatewayDiskCache;
  browser: InspectorBrowser;
}

export function registerDesktopIpc({
  getWindow,
  getGatewayState,
  restartGateway,
  gateways,
  cache,
  browser,
}: DesktopIpcOptions): () => void {
  const settings = new DesktopSettings();
  const notices = new ConversationNotices();
  function isMainFrame(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
    return event.senderFrame === event.sender.mainFrame;
  }

  registerBrowserIpc(browser, isMainFrame);

  ipcMain.handle('desktop:app-version', (event) => {
    if (!isMainFrame(event)) throw new Error('App information is only available in Jian.');
    return app.getVersion();
  });
  ipcMain.handle('desktop:preferences', (event) => {
    if (!isMainFrame(event)) throw new Error('App preferences are only available in Jian.');
    return settings.read();
  });
  ipcMain.handle('desktop:set-preference', (event, key: unknown, checked: unknown) => {
    if (
      !isMainFrame(event) ||
      typeof checked !== 'boolean' ||
      (key !== 'openAtLogin' && key !== 'notifyCompleted' && key !== 'notifyAttention')
    )
      throw new Error('Invalid desktop preference.');
    const next = settings.set(key, checked);
    if (key !== 'openAtLogin' && !checked) notices.close(key === 'notifyCompleted');
    return next;
  });
  ipcMain.handle('desktop:conversation-notice', (event, value: unknown) => {
    if (!isMainFrame(event) || !isConversationNotice(value)) return;
    const window = getWindow();
    if (
      window &&
      gateways.target(value.gatewayId) &&
      settings.permits(value.status === 'completed')
    ) {
      notices.show(window, value);
    }
  });
  ipcMain.handle('gateway:state', (event) => (isMainFrame(event) ? getGatewayState() : 'offline'));
  ipcMain.handle('gateway:restart', async (event) => {
    if (isMainFrame(event)) await restartGateway();
  });
  ipcMain.handle('gateway:open-logs', async (event) => {
    if (!isMainFrame(event)) return;
    const directory = app.getPath('logs');
    await mkdir(directory, { recursive: true });
    const failure = await shell.openPath(directory);
    if (failure) throw new Error('Could not open the gateway log folder.');
  });
  ipcMain.handle('gateways:list', (event) => (isMainFrame(event) ? gateways.list() : []));
  ipcMain.handle('gateways:connect', (event, input: unknown) => {
    if (!isMainFrame(event)) throw new Error('Gateway connections are only available in Jian.');
    return gateways.connect(input);
  });
  ipcMain.handle('gateways:disconnect', async (event, id: unknown) => {
    if (!isMainFrame(event) || typeof id !== 'string' || id === LOCAL_GATEWAY_ID) return;
    if (!gateways.target(id)) return;

    await gateways.disconnect(id);
    await cache.removeGateway(id).catch(() => {});
  });
  ipcMain.handle('gateways:clear-cache', (event, id: unknown, groups: unknown) => {
    if (!isMainFrame(event) || typeof id !== 'string' || !gateways.target(id)) return;
    if (
      Array.isArray(groups) &&
      groups.length <= gatewayCacheGroups.length &&
      groups.every((group) => gatewayCacheGroups.includes(group))
    ) {
      return cache.removeGroups(id, groups).catch(() => {});
    }
  });
  ipcMain.handle('desktop:pick-chat-folders', async (event) => {
    const window = getWindow();
    if (!window || !isMainFrame(event)) return null;
    const result = await dialog.showOpenDialog(window, {
      title: 'Choose folders',
      properties: ['openDirectory', 'multiSelections'],
    });
    return result.canceled ? null : result.filePaths;
  });
  ipcMain.handle('desktop:open-link', async (event, href: unknown) => {
    if (!isMainFrame(event) || typeof href !== 'string' || href.length > 4096) return;
    const url = URL.parse(href);
    if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      await shell.openExternal(url.href);
    }
  });
  return () => notices.close();
}

export function sendGatewayState(window: BrowserWindow | undefined, state: GatewayState): void {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('gateway:state-changed', state);
  }
}

export function sendGateways(
  window: BrowserWindow | undefined,
  connections: GatewayConnection[],
): void {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send('gateways:changed', connections);
  }
}
