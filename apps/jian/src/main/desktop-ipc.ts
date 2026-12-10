import { type BrowserWindow, type IpcMainInvokeEvent, ipcMain, shell } from 'electron';
import type { GatewayConnection, GatewayState } from '../shared/desktop';
import type { GatewayRegistry } from './gateway-registry';

interface DesktopIpcOptions {
  getWindow: () => BrowserWindow | undefined;
  getGatewayState: () => GatewayState;
  restartGateway: () => Promise<void> | undefined;
  gateways: GatewayRegistry;
}

export function registerDesktopIpc({
  getWindow,
  getGatewayState,
  restartGateway,
  gateways,
}: DesktopIpcOptions): void {
  function isMainFrame(event: IpcMainInvokeEvent): boolean {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
    return event.senderFrame === event.sender.mainFrame;
  }

  ipcMain.handle('gateway:state', (event) => (isMainFrame(event) ? getGatewayState() : 'offline'));
  ipcMain.handle('gateway:restart', async (event) => {
    if (isMainFrame(event)) await restartGateway();
  });
  ipcMain.handle('gateways:list', (event) => (isMainFrame(event) ? gateways.list() : []));
  ipcMain.handle('gateways:connect', (event, input: unknown) => {
    if (!isMainFrame(event)) throw new Error('Gateway connections are only available in Jian.');
    return gateways.connect(input);
  });
  ipcMain.handle('gateways:disconnect', (event, id: unknown) => {
    if (isMainFrame(event) && typeof id === 'string') return gateways.disconnect(id);
  });
  ipcMain.handle('desktop:open-link', async (event, href: unknown) => {
    if (!isMainFrame(event) || typeof href !== 'string' || href.length > 4096) return;
    const url = URL.parse(href);
    if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      await shell.openExternal(url.href);
    }
  });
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
