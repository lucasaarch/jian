import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** What only the desktop app can do. Nothing here is there in a browser. */

/** The page is there to be seen: the window is shown, unless the app was opened in the background. */
export const drawn = (): Promise<void> => invoke('drawn');

export const quit = (): Promise<void> => invoke('quit');

/** Calls back when the window is closed for the first time, which leaves it open. */
export const onFirstClose = (closed: () => void): Promise<() => void> =>
  listen('first-close', closed);

export const opensAtLogin = (): Promise<boolean> => invoke('plugin:autostart|is_enabled');

export const openAtLogin = (open: boolean): Promise<void> =>
  invoke(`plugin:autostart|${open ? 'enable' : 'disable'}`);
