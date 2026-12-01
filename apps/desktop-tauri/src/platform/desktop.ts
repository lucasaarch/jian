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

/** A part of the window, in its points. */
export interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** What there is to say of a conversation's page, when there is one. */
export const pageState = (page: string): Promise<PageState | null> =>
  invoke('page_state', { page });

/** Sends it somewhere, and makes it when there is none. Whether it could. */
export const goToPage = (page: string, url: string): Promise<boolean> =>
  invoke('page_go', { page, url });

export const actOnPage = (
  page: string,
  act: 'back' | 'forward' | 'reload' | 'stop',
): Promise<void> => invoke('page_act', { page, act });

/** Shows it over a part of the window, and takes away any other that is shown. */
export const showPage = (page: string, at: Place): Promise<boolean> =>
  invoke('page_show', { page, at });

export const hidePage = (): Promise<void> => invoke('page_hide');

/** It as it looks, as the address of a picture. */
export const picturePage = (page: string): Promise<string | null> =>
  invoke('page_picture', { page });
