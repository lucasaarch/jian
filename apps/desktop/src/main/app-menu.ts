import { app, type BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * The menu bar, without Electron's Reload and Force Reload: ⌘R/Ctrl+R runs the same local gateway
 * restart as the command palette, without reloading the panel. macOS keeps its Edit menu — copy and
 * paste answer to it there — and developer tools stay reachable from source only. Windows and Linux
 * draw no menu bar.
 */
export function setAppMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const view: MenuItemConstructorOptions[] = [
    ...(app.isPackaged
      ? []
      : [{ role: 'toggleDevTools' } as const, { type: 'separator' } as const]),
    { role: 'togglefullscreen' },
  ];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { label: 'View', submenu: view },
      { role: 'windowMenu' },
    ]),
  );
}

export type AppShortcut = 'restart-gateway' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'block';

/** The desktop handles these before Chromium can reload or apply inconsistent zoom defaults. */
export function appShortcut(
  input: Electron.Input,
  platform: NodeJS.Platform,
): AppShortcut | undefined {
  if (input.type !== 'keyDown') return undefined;
  const modifier = platform === 'darwin' ? input.meta : input.control;
  if (input.key === 'F5') return 'block';
  if (!modifier || input.alt) return undefined;
  const key = input.key.toLowerCase();
  if (key === 'r') return 'restart-gateway';
  if (key === '+' || key === '=' || key === 'add') return 'zoom-in';
  if (key === '-') return 'zoom-out';
  if (key === '0') return 'zoom-reset';
  return undefined;
}

/** Keep browser reload from bypassing the command-palette gateway restart. */
export function handleAppShortcuts(window: BrowserWindow, restartLocal: () => void): void {
  window.webContents.on('before-input-event', (event, input) => {
    const action = appShortcut(input, process.platform);
    if (!action) return;
    event.preventDefault();
    if (action === 'restart-gateway') restartLocal();
    if (action === 'zoom-reset') window.webContents.setZoomLevel(0);
    if (action === 'zoom-in')
      window.webContents.setZoomLevel(Math.min(5, window.webContents.getZoomLevel() + 1));
    if (action === 'zoom-out')
      window.webContents.setZoomLevel(Math.max(-5, window.webContents.getZoomLevel() - 1));
  });
}
