import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** What only the desktop app can do. Nothing here is there in a browser. */

/** The page is there to be seen: the window is shown, unless the app was opened in the background. */
export const drawn = (): Promise<void> => invoke('drawn');

/** Calls back when the window is closed for the first time, which leaves it open. */
export const onFirstClose = (closed: () => void): Promise<() => void> =>
  listen('first-close', closed);

/** Whether the system tells what agents leave while the app is not in front. */
export const notifies = (): Promise<boolean> => invoke('notifies');

export const setNotifies = (on: boolean): Promise<void> => invoke('set_notifies', { on });

/** Calls back with the conversation the person asked for in what the system told. */
export const onOpenThread = (
  opened: (place: { agentId: string; threadId: string }) => void,
): Promise<() => void> =>
  listen<{ agentId: string; threadId: string }>('open-thread', ({ payload }) => opened(payload));

export const opensAtLogin = (): Promise<boolean> => invoke('plugin:autostart|is_enabled');

export const openAtLogin = (open: boolean): Promise<void> =>
  invoke(`plugin:autostart|${open ? 'enable' : 'disable'}`);
