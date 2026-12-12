import { join } from 'node:path';
import { app, Menu, nativeImage, Tray } from 'electron';

export function createTray(openWindow: () => void): Tray {
  const isMac = process.platform === 'darwin';
  const directory = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'build');
  const image = nativeImage.createFromPath(
    join(directory, isMac ? 'trayTemplate.png' : 'tray.png'),
  );
  if (image.isEmpty()) throw new Error('Jian tray icon could not be loaded.');
  if (isMac) image.setTemplateImage(true);

  const tray = new Tray(image);
  tray.setToolTip('Jian');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Quit', click: () => app.quit() }]));
  // macOS opens the menu from the tray and reopens the window from the Dock.
  if (!isMac) tray.on('click', openWindow);
  return tray;
}
