import { join } from 'node:path';
import { BrowserWindow, Notification, shell } from 'electron';
import { APP_ORIGIN } from '../shared/bridge';
import { handleAppShortcuts } from './app-menu';
import { leavesArtifactFrame } from './artifact-frames';
import { submitInBrowser } from './forms';
import { explainedTray, trayExplained } from './preferences';
import { resourcesDir } from './tray';
import { keepWindowState, savedPlace } from './window-state';

/**
 * The width stays above the panel's phone width, 760 px (`phone` in packages/ui's kit.css and
 * lib/phone.ts): narrower, the window would swap its sidebar and conversation for a phone's layout.
 */
const MINIMUM = { width: 800, height: 520 };

/**
 * The one window. Closing it hides it: the app keeps watching its gateways from the tray, and the
 * next open shows the same panel where it was, without loading it again.
 */
export function createWindow(options: {
  quitting: () => boolean;
  restartLocal: () => void;
}): BrowserWindow {
  // Where it was left, on a screen that is still there; the first time, a size and the centre.
  const { bounds, saved } = savedPlace(MINIMUM);
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    ...bounds,
    minWidth: MINIMUM.width,
    minHeight: MINIMUM.height,
    show: false,
    title: 'Jian',
    backgroundColor: '#050505',
    // The app draws its own title bar. macOS keeps its traffic lights, inset into that bar;
    // Windows and Linux lose the system's frame, and the bar draws their buttons on the right.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 15 } }
      : { frame: false }),
    // Windows and Linux show this in the taskbar and the window switcher; macOS takes the bundle's.
    ...(process.platform === 'darwin' ? {} : { icon: join(resourcesDir(), 'icon.png') }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Chromium's own PDF reader is a plugin: without it the viewer's PDF frame stays blank.
      // It is the only plugin Electron ships.
      plugins: true,
    },
  });

  keepWindowState(window, saved);
  handleAppShortcuts(window, options.restartLocal);
  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (options.quitting()) return;
    event.preventDefault();
    window.hide();
    explainTray();
  });

  // Links to the outside world open in the owner's browser, never inside the app; a form posted
  // to a new tab is posted from there too.
  window.webContents.setWindowOpenHandler(({ url, postBody }) => {
    if (postBody && url.startsWith('https:')) void submitInBrowser(url, postBody);
    else if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(APP_ORIGIN)) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });

  // An Artifact runs in frames, and none of them may go anywhere: the address is a way out for data.
  window.webContents.on('will-frame-navigate', (event) => {
    const { url, isMainFrame, frame } = event;
    if (
      !leavesArtifactFrame({
        isMainFrame,
        url,
        frameUrl: frame?.url ?? '',
        parentUrl: frame?.parent?.url,
      })
    )
      return;
    event.preventDefault();
  });

  // The title bar shows maximize or restore, whichever the window would do next.
  const maximized = () => window.webContents.send('window:maximized', window.isMaximized());
  window.on('maximize', maximized);
  window.on('unmaximize', maximized);
  const fullScreen = () => window.webContents.send('window:fullScreen', window.isFullScreen());
  window.on('enter-full-screen', fullScreen);
  window.on('leave-full-screen', fullScreen);

  void window.loadURL(`${APP_ORIGIN}/index.html`);
  return window;
}

export function reveal(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/**
 * On Windows and Linux a closed window looks like a closed app, and an app still running looks
 * stuck: the first time it hides, the owner is told where Jian went and how to quit it. macOS
 * keeps it in the Dock and the menu bar, where it is plain.
 */
function explainTray(): void {
  if (process.platform === 'darwin' || trayExplained() || !Notification.isSupported()) return;
  new Notification({
    title: 'Jian is still running',
    body: 'It keeps answering from the notification area. To quit, right-click its icon there and choose Quit Jian.',
  }).show();
  void explainedTray();
}
