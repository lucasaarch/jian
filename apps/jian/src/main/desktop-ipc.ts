import { type BrowserWindow, type IpcMainInvokeEvent, ipcMain, shell } from 'electron';
import type { GatewayState } from '../shared/desktop';

interface DesktopIpcOptions {
  getWindow: () => BrowserWindow | undefined;
  getGatewayState: () => GatewayState;
  restartGateway: () => Promise<void> | undefined;
}

export function registerDesktopIpc({
  getWindow,
  getGatewayState,
  restartGateway,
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
