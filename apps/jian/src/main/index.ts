import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, type BrowserWindow, dialog, type Event, safeStorage, shell } from 'electron';
import { createAppUpdater } from './app-updater';
import { InspectorBrowser } from './browser/inspector-browser';
import { getGatewayCacheDirectory } from './cache-directory';
import { createCloudSession } from './cloud-session';
import {
  registerDesktopIpc,
  sendAppUpdateState,
  sendGatewayState,
  sendGateways,
} from './desktop-ipc';
import { GatewayDiskCache } from './gateway-cache';
import { GatewayRegistry, type GatewayVault } from './gateway-registry';
import { LocalGateway } from './local-gateway';
import { createMainWindow } from './main-window';
import { registerAppProtocol, registerAppScheme } from './protocol';
import { createTray } from './tray';

let profileSetupError: Error | undefined;
try {
  configureApp();
} catch (error) {
  profileSetupError = error instanceof Error ? error : new Error('Could not prepare Jian data.');
}
registerAppScheme();

if (profileSetupError) {
  void app.whenReady().then(() => {
    dialog.showErrorBox('Close Jian before upgrading', profileSetupError.message);
    app.quit();
  });
} else if (app.requestSingleInstanceLock()) {
  void startApp();
} else {
  app.quit();
}

async function startApp(): Promise<void> {
  await app.whenReady();

  let mainWindow: BrowserWindow | undefined;
  const updates = createAppUpdater((state) => sendAppUpdateState(mainWindow, state));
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
    updates,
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
  updates.start();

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
    updates.dispose();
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
  // Keep development and packaged builds on one profile so local data carries into releases.
  app.setPath(
    'userData',
    profileDirectory ? resolve(profileDirectory) : resolveUserDataDirectory(app.getPath('appData')),
  );
  app.setAppLogsPath(join(app.getPath('userData'), 'logs'));
}

function resolveUserDataDirectory(appDataDirectory: string): string {
  const currentDirectory = join(appDataDirectory, 'Jian');
  if (existsSync(currentDirectory)) return currentDirectory;

  // Preserve profiles created by earlier builds, preferring the long-lived dev profile.
  const legacyDirectory = [
    join(appDataDirectory, 'Jian v2 Dev'),
    join(appDataDirectory, 'Jian v2'),
  ].find(existsSync);
  if (!legacyDirectory) return currentDirectory;

  const databaseDirectory = join(legacyDirectory, 'gateway', 'postgres');
  if (hasRunningPostgres(databaseDirectory)) {
    throw new Error('Quit the other Jian window and reopen Jian to move its local data safely.');
  }

  renameSync(legacyDirectory, currentDirectory);
  return currentDirectory;
}

function hasRunningPostgres(databaseDirectory: string): boolean {
  let processId: number;
  try {
    processId = Number(
      readFileSync(join(databaseDirectory, 'postmaster.pid'), 'utf8').split('\n')[0],
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }

  if (!Number.isSafeInteger(processId) || processId <= 0) return false;

  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}
