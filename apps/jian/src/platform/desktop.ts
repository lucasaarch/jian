import type { RunLeft } from '@jian/protocol';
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

/** Tells the tray how many agents are at work. */
export const runsWorking = (agents: number): Promise<void> => invoke('runs_working', { agents });

/** Tells the host a run ended, to be notified of if the window is not in front. */
export const runEnded = (ended: RunLeft): Promise<void> => invoke('run_ended', { ...ended });

/** What the system lets agents do on this computer's screen: read it, and move and type. */
export interface ComputerAllowed {
  screen: boolean;
  input: boolean;
}

export const computerAllowed = (): Promise<ComputerAllowed> => invoke('computer_allowed');

/** Has the system ask the person, and shows them where they allow it. */
export const askComputer = (permission: 'screen' | 'input'): Promise<void> =>
  invoke('computer_ask', { permission });

/** Calls back with the conversation the person asked for in what the system told. */
export const onOpenThread = (
  opened: (place: { agentId: string; threadId: string }) => void,
): Promise<() => void> =>
  listen<{ agentId: string; threadId: string }>('open-thread', ({ payload }) => opened(payload));

export const opensAtLogin = (): Promise<boolean> => invoke('plugin:autostart|is_enabled');

export const openAtLogin = (open: boolean): Promise<void> =>
  invoke(`plugin:autostart|${open ? 'enable' : 'disable'}`);

/** A part of the window, in its points. */
export interface Spot {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface BrowserTab {
  id: number;
  /** Empty before it was anywhere. */
  url: string;
  title: string;
  loading: boolean;
  /** Whether it is the one the agent works in. */
  agent: boolean;
}

/** A conversation's browser, and of its tab in front what can be done with it. */
export interface BrowserState {
  tabs: BrowserTab[];
  active: number | null;
  canGoBack: boolean;
  canGoForward: boolean;
  favorite: boolean;
  /** Why it could not be opened. */
  error: string | null;
  /** What the agent's pages brought, the last one first. */
  downloads: BrowserDownload[];
}

/** A file that a page brings into the person's Downloads folder. */
export interface BrowserDownload {
  id: number;
  /** What it is called there; empty until that is known. */
  name: string;
  /** In bytes, while it is on its way. */
  received: number;
  /** In bytes, where the site says. */
  total: number | null;
  state: 'going' | 'done' | 'failed' | 'cancelled';
  /** Why it did not come. */
  error: string | null;
}

/** A page to go back to. */
export interface BrowserPlace {
  url: string;
  title: string;
}

export interface BrowserPlaces {
  favorites: BrowserPlace[];
  recents: BrowserPlace[];
}

export interface CookieSource {
  id: string;
  name: string;
}

export type BrowserAct = 'back' | 'forward' | 'reload' | 'reloadAll' | 'stop';
export type BrowserClearing = 'history' | 'cookies' | 'cache';

// A conversation is named by its agent and its thread, as the gateway names its page.

export const browserState = (conversation: string): Promise<BrowserState> =>
  invoke('browser_state', { conversation });

/** Sends the tab in front somewhere, and makes one when there is none. Whether it could. */
export const browserGo = (conversation: string, url: string): Promise<boolean> =>
  invoke('browser_go', { conversation, url });

export const browserAct = (conversation: string, act: BrowserAct): Promise<void> =>
  invoke('browser_act', { conversation, act });

export const newBrowserTab = (conversation: string): Promise<number> =>
  invoke('browser_new_tab', { conversation });

export const selectBrowserTab = (conversation: string, tab: number): Promise<void> =>
  invoke('browser_select_tab', { conversation, tab });

export const closeBrowserTab = (conversation: string, tab: number): Promise<void> =>
  invoke('browser_close_tab', { conversation, tab });

/** Opens the tab that was closed last again. Whether there was one. */
export const reopenBrowserTab = (conversation: string): Promise<boolean> =>
  invoke('browser_reopen_tab', { conversation });

/** Whether the keys that close the window close a tab instead. */
export const takeBrowserClose = (taken: boolean): Promise<void> =>
  invoke('browser_take_close', { taken });

export const cancelDownload = (id: number): Promise<void> =>
  invoke('browser_cancel_download', { id });

/** Opens a file that was downloaded. Whether it is still there. */
export const openDownload = (id: number): Promise<boolean> =>
  invoke('browser_open_download', { id });

/** Shows a file that was downloaded in its folder. Whether it is still there. */
export const revealDownload = (id: number): Promise<boolean> =>
  invoke('browser_reveal_download', { id });

/** Takes the downloads that ended out of the list. The files stay. */
export const forgetDownloads = (conversation: string): Promise<void> =>
  invoke('browser_forget_downloads', { conversation });

/**
 * Shows the page in front over a part of the window, and takes away any other that is shown. `under`
 * the document, it is seen where that is transparent, and what is drawn there is over it.
 */
export const showBrowser = (conversation: string, at: Spot, under: boolean): Promise<void> =>
  invoke('browser_show', { conversation, at, under });

export const hideBrowser = (): Promise<void> => invoke('browser_hide');

/** Puts a picture of the page in front where it can be pasted from. Whether it could. */
export const copyBrowserPicture = (conversation: string): Promise<boolean> =>
  invoke('browser_copy_picture', { conversation });

export const browserPlaces = (conversation: string): Promise<BrowserPlaces> =>
  invoke('browser_places', { conversation });

/** Of none, the page in front: as it is, and not as it was last heard of. */
export const setBrowserFavorite = (
  conversation: string,
  place: BrowserPlace | null,
  on: boolean,
): Promise<void> => invoke('browser_set_favorite', { conversation, place, on });

export const forgetBrowserPlace = (conversation: string, url: string): Promise<void> =>
  invoke('browser_forget', { conversation, url });

/** Throws something away, of all the conversations of the agent. */
export const clearBrowser = (conversation: string, what: BrowserClearing): Promise<void> =>
  invoke('browser_clear', { conversation, what });

/** The browsers on this computer that cookies can be brought from. */
export const cookieSources = (): Promise<CookieSource[]> => invoke('browser_cookie_sources');

/** Brings them all, or those of one site. macOS may ask the person, and this waits. */
export const importCookies = (
  conversation: string,
  source: string,
  site: string | null,
): Promise<{ imported: number; refused: number }> =>
  invoke('browser_import_cookies', { conversation, source, site });

/** Calls back with the app's own keys that were pressed in a page, which has them otherwise. */
export const onBrowserKeys = (
  pressed: (key: string, shift: boolean) => void,
): Promise<() => void> =>
  listen<[string, boolean]>('browser-keys', ({ payload: [key, shift] }) => pressed(key, shift));

/** Calls back with native AppKit scroll phases, which distinguish a trackpad release from a pause. */
export const onTrackpadScrollPhase = (changed: (phase: number) => void): Promise<() => void> =>
  listen<number>('trackpad-scroll-phase', ({ payload }) => changed(payload));

/** The credential the panel signs with, and the gateway it opens. The host keeps it in the keychain. */
export interface Session {
  kind: 'cloud' | 'own';
  gatewayUrl: string;
  token: string;
  expiresAt: string | null;
}

/** The session in the keychain, or none: the person has to sign in. */
export const sessionCurrent = (): Promise<Session | null> => invoke('session_current');

/** Checks the Cloud's current gateway without changing the session token. */
export const sessionRefreshGateway = (): Promise<Session | null> =>
  invoke('session_refresh_gateway');

/** Signs in to a server of the person's own. Refused with why in words. */
export const sessionSetOwn = (gatewayUrl: string, token: string): Promise<Session> =>
  invoke('session_set_own', { gatewayUrl, token });

/** Opens the Cloud's sign-in in the browser; resolves once the person is back, rejects with why. */
export const sessionSignIn = (): Promise<Session> => invoke('session_sign_in');

/** Gives up waiting for the browser: the pending `sessionSignIn` rejects. */
export const sessionCancelSignIn = (): Promise<void> => invoke('session_cancel_sign_in');

/** Forgets the session after a `401` from the gateway. */
export const sessionClear = (): Promise<void> => invoke('session_clear');

/** Revokes this Cloud refresh family when possible, then forgets the session. */
export const sessionSignOut = (): Promise<void> => invoke('session_sign_out');

/** Calls back when the session was made or forgotten (`null`). */
export const onSessionChanged = (changed: (session: Session | null) => void): Promise<() => void> =>
  listen<Session | null>('session_changed', ({ payload }) => changed(payload));

/**
 * What this computer is to the home: a machine whose worker the host runs, one the panel has to
 * register under `name`, or none.
 */
export type Standing =
  | { state: 'running'; machineId: string }
  | { state: 'register'; name: string }
  | { state: 'off' };

/** The panel has a session on `gatewayUrl`: the host runs as the machine it keeps for it, or asks. */
export const machineStart = (gatewayUrl: string): Promise<Standing> =>
  invoke('machine_start', { gatewayUrl });

/** Hands the host the token of the machine the panel issued for this computer. */
export const machineSet = (issued: {
  gatewayUrl: string;
  machineId: string;
  token: string;
}): Promise<Standing> => invoke('machine_set', { issued });

/** Stops the worker and forgets its token: the machine to revoke, if this computer was one. */
export const machineSignOut = (): Promise<string | null> => invoke('machine_sign_out');

/** Calls back when the gateway refused the machine's token. */
export const onMachineChanged = (changed: (standing: Standing) => void): Promise<() => void> =>
  listen<Standing>('machine_changed', ({ payload }) => changed(payload));
