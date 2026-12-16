import { join, resolve } from 'node:path';
import { app, type BrowserWindow, type Event, safeStorage, shell } from 'electron';
import { InspectorBrowser } from './browser/inspector-browser';
import { getGatewayCacheDirectory } from './cache-directory';
import { createCloudSession } from './cloud-session';
import { registerDesktopIpc, sendGatewayState, sendGateways } from './desktop-ipc';
import { GatewayDiskCache } from './gateway-cache';
import { GatewayRegistry, type GatewayVault } from './gateway-registry';
import { LocalGateway } from './local-gateway';
import { createMainWindow } from './main-window';
import { registerAppProtocol, registerAppScheme } from './protocol';
import { createTray } from './tray';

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
  const browser = new InspectorBrowser(() => mainWindow, app.getPath('userData'));
  let quitting = false;
  let restarting: Promise<void> | undefined;
  const gateway = new LocalGateway((state) => sendGatewayState(mainWindow, state));
  const cache = new GatewayDiskCache(getGatewayCacheDirectory(app.getPath('userData')), {
    modelCatalogVersion: app.getVersion(),
  });
  const vault: GatewayVault = {
    async available() {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      if (process.platform !== 'linux') return true;
      const backend = safeStorage.getSelectedStorageBackend();
      // The Linux basic backend uses a fixed password instead of a credential store.
      return backend !== 'basic_text' && backend !== 'unknown';
    },
    encrypt: (token) => safeStorage.encryptStringAsync(token),
    decrypt: (sealed) => safeStorage.decryptStringAsync(sealed),
  };
  const cloud = createCloudSession({
    file: join(app.getPath('userData'), 'cloud-session'),
    origin: process.env.JIAN_CLOUD_URL,
    vault,
    openBrowser: (url) => shell.openExternal(url),
    onChange: () => sendGateways(mainWindow, gateways.list()),
  });
  const gateways = new GatewayRegistry(
    gateway,
    join(app.getPath('userData'), 'gateways.json'),
    vault,
    (connections) => sendGateways(mainWindow, connections),
    cloud,
  );

  registerAppProtocol(gateways, join(import.meta.dirname, '../renderer'), cache, cloud);
  const closeNotices = registerDesktopIpc({
    getWindow: () => mainWindow,
    getGatewayState: () => gateway.state,
    restartGateway,
    gateways,
    cache,
    browser,
  });
  let tray: ReturnType<typeof createTray> | undefined;
  try {
    tray = createTray(openMainWindow);
  } catch (error) {
    console.error('Could not create the Jian tray icon.', error);
  }

  app.on('activate', openMainWindow);
  app.on('second-instance', openMainWindow);
  app.on('window-all-closed', () => {
    if (!tray && process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', quitAfterStoppingGateway);

  openMainWindow();
  void gateway.start();

  function openMainWindow(): void {
    if (quitting) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
      return;
    }

    const window = createMainWindow();
    mainWindow = window;
    browser.attach(window);
    window.on('close', (event) => {
      if (quitting || !tray) return;
      // The renderer still receives conversation events while the window is hidden.
      event.preventDefault();
      window.hide();
    });
    window.once('closed', () => {
      closeNotices();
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
    browser.flush();
    tray?.destroy();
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
