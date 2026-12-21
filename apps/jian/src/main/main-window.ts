import { join } from 'node:path';
import { app, BrowserWindow, Menu, nativeTheme, screen } from 'electron';
import { APP_URL, type TrackpadScrollPhase } from '../shared/desktop';
import { isAllowedArtifactPreviewNavigation } from './artifact-preview';
import { readWindowState, restoreWindowBounds, saveWindowState } from './window-state';

const minimum = { width: 760, height: 560 };

const scrollPhases: Partial<Record<Electron.InputEvent['type'], TrackpadScrollPhase>> = {
  gestureScrollBegin: 'begin',
  gestureScrollEnd: 'end',
  gestureFlingStart: 'end',
  gesturePinchBegin: 'cancel',
  touchCancel: 'cancel',
};

export function createMainWindow(): BrowserWindow {
  const icon = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(app.getAppPath(), 'build', 'icon.png');
  const isMac = process.platform === 'darwin';
  if (isMac && !app.isPackaged) app.dock?.setIcon(icon);
  const statePath = join(app.getPath('userData'), 'window-state.json');
  const state = readWindowState(statePath);
  const bounds = state ? restoreWindowBounds(state, screen, minimum) : undefined;

  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    ...bounds,
    minWidth: minimum.width,
    minHeight: minimum.height,
    title: 'Jian',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          // A 15 px top inset centers the 14 px native buttons in the 44 px toolbar.
          trafficLightPosition: { x: 12, y: 15 },
        }
      : { icon }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (state?.maximized) window.maximize();
  saveWindowState(window, statePath, screen);

  // Keep the preload attached to Jian. External links go through the desktop IPC.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // Artifact previews are sandboxed subframes; prevent their scripts from issuing
  // top-level or frame navigations that could send artifact content to another host.
  window.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    const initiatedByMainFrame = event.initiator === window.webContents.mainFrame;
    if (!isAllowedArtifactPreviewNavigation(event.url, initiatedByMainFrame))
      event.preventDefault();
  });

  window.webContents.on('context-menu', (_, { x, y }) => {
    Menu.buildFromTemplate([
      { label: 'Inspect Element', click: () => window.webContents.inspectElement(x, y) },
    ]).popup({ window });
  });

  // DOM wheel events carry the distance but omit the native gesture boundaries.
  window.webContents.on('input-event', (_, input) => {
    const phase = scrollPhases[input.type];
    if (phase) window.webContents.send('desktop:trackpad-scroll-phase', phase);
  });

  void window.loadURL(APP_URL);
  return window;
}
