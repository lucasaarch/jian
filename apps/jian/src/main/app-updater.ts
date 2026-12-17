import { clearInterval, setInterval } from 'node:timers';
import { app } from 'electron';
import electronUpdater from 'electron-updater';
import type { DesktopUpdateState } from '../shared/desktop';

const { autoUpdater } = electronUpdater;
const updateCheckIntervalMs = 6 * 60 * 60 * 1000;

/**
 * Owns the packaged app's update lifecycle. Checks run on launch and every six hours;
 * downloads happen in the background, but installing waits for the user to restart.
 */
export function createAppUpdater(onStateChange: (state: DesktopUpdateState) => void) {
  let state: DesktopUpdateState = { status: 'idle' };
  let checkTimer: NodeJS.Timeout | undefined;
  let started = false;

  function publish(next: DesktopUpdateState): void {
    state = next;
    onStateChange(next);
  }

  function start(): void {
    if (started) return;
    started = true;

    if (!app.isPackaged || !['darwin', 'linux', 'win32'].includes(process.platform)) {
      publish({ status: 'unsupported' });
      return;
    }

    // Beta builds follow prereleases. Stable builds only follow GitHub's latest stable release.
    autoUpdater.allowPrerelease = app.getVersion().includes('-');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('checking-for-update', () => publish({ status: 'checking' }));
    autoUpdater.on('update-not-available', () => publish({ status: 'up-to-date' }));
    autoUpdater.on('update-available', (info) => {
      publish({ status: 'downloading', version: info.version, percent: 0 });
    });
    autoUpdater.on('download-progress', (progress) => {
      const version = state.status === 'downloading' ? state.version : app.getVersion();
      publish({ status: 'downloading', version, percent: Math.round(progress.percent) });
    });
    autoUpdater.on('update-downloaded', ({ version }) => {
      publish({ status: 'ready', version });
    });
    autoUpdater.on('error', (error) => {
      console.error('Could not update Jian Desktop.', error);
      publish({ status: 'error' });
    });

    void checkForUpdates();
    checkTimer = setInterval(() => void checkForUpdates(), updateCheckIntervalMs);
    checkTimer.unref();
  }

  async function checkForUpdates(): Promise<void> {
    if (
      !app.isPackaged ||
      state.status === 'checking' ||
      state.status === 'downloading' ||
      state.status === 'ready'
    ) {
      return;
    }

    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('Could not check for Jian Desktop updates.', error);
      publish({ status: 'error' });
    }
  }

  function install(): void {
    if (state.status !== 'ready') return;
    autoUpdater.quitAndInstall(false, true);
  }

  function dispose(): void {
    if (checkTimer) clearInterval(checkTimer);
    checkTimer = undefined;
  }

  return {
    state: () => state,
    start,
    check: checkForUpdates,
    install,
    dispose,
  };
}
