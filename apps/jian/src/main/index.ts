import { join, resolve } from 'node:path';
import { app, type BrowserWindow, type Event } from 'electron';
import { registerDesktopIpc, sendGatewayState } from './desktop-ipc';
import { LocalGateway } from './local-gateway';
import { createMainWindow } from './main-window';
import { registerAppProtocol, registerAppScheme } from './protocol';

configureApp();
registerAppScheme();

if (app.requestSingleInstanceLock()) {
  void startApp();
} else {
  app.quit();
}

async function startApp(): Promise<void> {
  await app.whenReady();

  let mainWindow: BrowserWindow | undefined;
  let quitting = false;
  let restarting: Promise<void> | undefined;
  const gateway = new LocalGateway((state) => sendGatewayState(mainWindow, state));

  registerAppProtocol(gateway, join(import.meta.dirname, '../renderer'));
  registerDesktopIpc({
    getWindow: () => mainWindow,
    getGatewayState: () => gateway.state,
    restartGateway,
  });

  app.on('activate', openMainWindow);
  app.on('second-instance', openMainWindow);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', quitAfterStoppingGateway);

  openMainWindow();
  void gateway.start();

  function openMainWindow(): void {
    if (quitting) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      return;
    }

    mainWindow = createMainWindow();
    mainWindow.once('closed', () => {
      mainWindow = undefined;
    });
  }

  function restartGateway(): Promise<void> | undefined {
    if (quitting) return;
    restarting ??= gateway.restart().finally(() => {
      restarting = undefined;
    });
    return restarting;
  }

  async function quitAfterStoppingGateway(event: Event): Promise<void> {
    event.preventDefault();
    if (quitting) return;
    quitting = true;

    // Let an in-flight restart settle before stopping its replacement process.
    await restarting?.catch(console.error);
    await gateway.stop().catch(console.error);
    app.removeListener('before-quit', quitAfterStoppingGateway);
    app.quit();
  }
}

function configureApp(): void {
  app.setName('Jian');
  if (process.platform === 'win32' && app.isPackaged) {
    app.setAppUserModelId('app.usejian.desktop');
  }

  // Electron uses the profile directory for the single-instance lock.
  const profileDirectory = app.commandLine.getSwitchValue('user-data-dir');
  const profileName = app.isPackaged ? 'Jian v2' : 'Jian v2 Dev';
  app.setPath(
    'userData',
    profileDirectory ? resolve(profileDirectory) : join(app.getPath('appData'), profileName),
  );
  app.setAppLogsPath(join(app.getPath('userData'), 'logs'));
}
