import { join, resolve } from 'node:path';
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { APP_URL, CODEX_LOGIN_URL } from '../shared/desktop';
import { LocalGateway } from './local-gateway';
import { registerAppProtocol } from './protocol';

app.setName('Jian');
if (process.platform === 'win32' && app.isPackaged) {
  app.setAppUserModelId('app.usejian.desktop');
}
const profileDirectory = app.commandLine.getSwitchValue('user-data-dir');
const profileName = app.isPackaged ? 'Jian v2' : 'Jian v2 Dev';
app.setPath(
  'userData',
  profileDirectory ? resolve(profileDirectory) : join(app.getPath('appData'), profileName),
);
app.setAppLogsPath(join(app.getPath('userData'), 'logs'));
if (!app.requestSingleInstanceLock()) app.quit();
else void start();

async function start() {
  const gateway = new LocalGateway();
  let window: BrowserWindow | undefined;
  let quitting = false;
  const open = () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
      return;
    }
    window = new BrowserWindow({
      width: 1200,
      height: 820,
      minWidth: 760,
      minHeight: 560,
      title: 'Jian',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.on('closed', () => {
      window = undefined;
    });
    void window.loadURL(APP_URL);
  };

  await app.whenReady();
  registerAppProtocol(gateway, join(import.meta.dirname, '../renderer'));
  const isApp = (event: Electron.IpcMainInvokeEvent) =>
    event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame;
  ipcMain.handle('gateway:state', (event) => (isApp(event) ? gateway.state : 'offline'));
  ipcMain.handle('gateway:restart', async (event) => {
    if (isApp(event) && !quitting) await gateway.restart();
  });
  ipcMain.handle('gateway:codex-login', async (event) => {
    if (isApp(event)) await shell.openExternal(CODEX_LOGIN_URL);
  });
  ipcMain.handle('desktop:open-link', async (event, href: unknown) => {
    if (!isApp(event) || typeof href !== 'string' || href.length > 4096) return;
    const url = URL.parse(href);
    if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      await shell.openExternal(url.href);
    }
  });
  app.on('activate', open);
  app.on('second-instance', open);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void gateway
      .stop()
      .catch(console.error)
      .finally(() => app.quit());
  });
  open();
  void gateway.start();
}
