import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  type BrowserWindow,
  ClipboardItem,
  clipboard,
  session,
  shell,
  WebContentsView,
} from 'electron';
import {
  type BrowserAction,
  type BrowserBounds,
  type BrowserScope,
  type BrowserState,
  type BrowserTab,
  browserProfileKey,
  browserScopeKey,
  type CookieSourceId,
} from '../../shared/browser';
import { addressFrom, webAddress } from './address';
import { importCookies as importBrowserCookies, listCookieSources } from './cookie-import';
import { loadFavicon } from './favicon';
import { forgetSnapshot } from './page-control';
import { BrowserPlaces } from './places';
import { BrowserTabsFile, type SavedBrowserTabs } from './tabs-file';

type Tab = BrowserTab & {
  view?: WebContentsView;
  error?: string;
  lastUsed?: number;
  releaseTimer?: NodeJS.Timeout;
};

type Conversation = Omit<SavedBrowserTabs, 'tabs'> & { tabs: Tab[]; draft: boolean };

const BACKGROUND_PAGES = 3;
const BACKGROUND_LIFETIME_MS = 30_000;
const SAVED_CONVERSATIONS = 100;
const TITLE_UPDATE_MS = 250;

/** A conversation owns its tabs. Only login state and places are shared within an agent. */
export class InspectorBrowser {
  private conversations = new Map<string, Conversation>();
  private partitions = new Map<string, Electron.Session>();
  private current?: Conversation;
  private attached?: WebContentsView;
  private cover?: { tab: Tab; image: Promise<Electron.NativeImage | null> };
  private readonly places: BrowserPlaces;
  private readonly saved: BrowserTabsFile;

  constructor(
    private readonly window: () => BrowserWindow | undefined,
    directory: string,
  ) {
    this.places = new BrowserPlaces(() => join(directory, 'browser-places.json'));
    this.saved = new BrowserTabsFile(join(directory, 'browser-tabs.json'));
    for (const data of this.saved.read()) {
      this.conversations.set(data.key, {
        ...data,
        draft: false,
        activeId: data.tabs.some(({ id }) => id === data.activeId)
          ? data.activeId
          : data.tabs[0]?.id,
      });
    }
  }

  attach(window: BrowserWindow) {
    window.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.detach();
    });
    window.webContents.on('render-process-gone', () => this.detach());
    window.once('closed', () => {
      this.attached = undefined;
      for (const chat of this.conversations.values()) {
        for (const tab of chat.tabs) this.release(tab);
      }
    });
  }

  flush() {
    this.places.flush();
    this.saved.flush();
  }

  show(scope: BrowserScope, adoptDraft: boolean): BrowserState {
    const profile = browserProfileKey(scope);
    const key = browserScopeKey(scope);
    const draftKey = browserScopeKey({ ...scope, conversationId: null });
    if (this.current?.key !== key) {
      this.detach();
      const previous = this.current;
      let next = this.conversations.get(key);
      if (!next && adoptDraft && scope.conversationId !== null && previous?.key === draftKey) {
        this.conversations.delete(previous.key);
        previous.key = key;
        previous.draft = false;
        next = previous;
      } else if (previous?.draft) {
        for (const tab of previous.tabs) this.release(tab);
        this.conversations.delete(previous.key);
      } else if (previous) {
        for (const tab of previous.tabs) {
          if (!tab.view) continue;
          tab.releaseTimer ??= setTimeout(() => this.release(tab), BACKGROUND_LIFETIME_MS);
          tab.releaseTimer.unref();
        }
      }
      next ??= { key, profile, draft: scope.conversationId === null, tabs: [] };
      this.conversations.delete(key);
      this.conversations.set(key, next);
      this.current = next;
      for (const tab of next.tabs) {
        clearTimeout(tab.releaseTimer);
        tab.releaseTimer = undefined;
      }
      this.trim();
      this.changed();
    }
    return this.state(this.current);
  }

  private active(chat = this.current) {
    return chat?.tabs.find((tab) => tab.id === chat.activeId);
  }

  private state(chat: Conversation): BrowserState {
    const tab = this.active(chat);
    const contents = tab?.view?.webContents;
    return {
      key: chat.key,
      tabs: chat.tabs.map(({ id, url, title }) => ({ id, url, title })),
      activeId: tab?.id,
      loading: contents?.isLoadingMainFrame() ?? false,
      canBack: contents?.navigationHistory.canGoBack() ?? false,
      canForward: contents?.navigationHistory.canGoForward() ?? false,
      error: tab?.error,
      favorite: this.places.isFavorite(chat.profile, tab?.url ?? ''),
      ...this.places.view(chat.profile),
    };
  }

  private changed(chat = this.current) {
    this.saved.save(() =>
      [...this.conversations.values()].flatMap(({ key, profile, tabs, activeId, draft }) =>
        !draft && tabs.length
          ? [
              {
                key,
                profile,
                activeId,
                tabs: tabs.map(({ id, url, title }) => ({ id, url, title })),
              },
            ]
          : [],
      ),
    );
    const contents = this.window()?.webContents;
    if (chat && chat === this.current && contents && !contents.isDestroyed()) {
      contents.send('inspector-browser:changed', this.state(chat));
    }
  }

  private partition(profile: string) {
    const previous = this.partitions.get(profile);
    if (previous) return previous;
    const hash = createHash('sha256').update(profile).digest('hex').slice(0, 24);
    const isolated = session.fromPartition(`persist:jian-inspector-${hash}`);
    isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', (event) => event.preventDefault());
    isolated.webRequest.onBeforeRequest(({ url, resourceType }, done) => {
      // Web pages run in their own session and cannot reach the jian:// app or local files.
      const subresource = resourceType !== 'mainFrame' && /^(data:|blob:|wss?:)/i.test(url);
      done({ cancel: !webAddress(url) && !subresource });
    });
    this.partitions.set(profile, isolated);
    return isolated;
  }

  cookieSources() {
    return listCookieSources();
  }

  async importCookies(scope: BrowserScope, source: CookieSourceId, hostname?: string) {
    const profile = browserProfileKey(scope);
    const result = await importBrowserCookies(this.partition(profile), source, hostname);
    return result;
  }

  private live(chat: Conversation, tab: Tab) {
    tab.lastUsed = Date.now();
    if (tab.view) return tab.view;

    const view = new WebContentsView({
      webPreferences: {
        session: this.partition(chat.profile),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        safeDialogs: true,
        navigateOnDragDrop: false,
      },
    });
    tab.view = view;
    view.setVisible(false);
    const contents = view.webContents;
    const guardNavigation = (event: Electron.Event<{ url: string }>) => {
      if (!webAddress(event.url)) event.preventDefault();
    };
    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      const address = webAddress(url);
      if (address) this.load(chat, tab, address);
      return { action: 'deny' };
    });
    contents.on('before-input-event', (event, input) => {
      if (this.attached !== view || input.type !== 'keyDown' || input.isAutoRepeat) return;
      const mac = process.platform === 'darwin';
      if (input.alt || (mac ? !input.meta || input.control : !input.control || input.meta)) return;
      const key = input.key.toLowerCase();
      if (!(input.shift ? ['b', 'p', 'r'] : ['b', 'k', 'l', 'r', 't', 'w']).includes(key)) return;
      event.preventDefault();
      this.window()?.webContents.send('inspector-browser:shortcut', { key, shift: input.shift });
    });
    let faviconRequest: AbortController | undefined;
    let faviconPage: string | undefined;
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        forgetSnapshot(contents);
        faviconRequest?.abort();
        faviconRequest = undefined;
        faviconPage = undefined;
        tab.error = undefined;
        this.changed(chat);
      }
    });
    contents.on('did-navigate', (_event, url) => {
      const address = webAddress(url);
      if (!address) return;
      tab.url = address;
      tab.title = contents.getTitle();
      this.places.visited(chat.profile, address, tab.title);
      this.changed(chat);
    });
    contents.on('did-navigate-in-page', (_event, url, mainFrame) => {
      const address = webAddress(url);
      if (mainFrame && address) {
        forgetSnapshot(contents);
        tab.url = address;
        this.changed(chat);
      }
    });
    // Sites can change their title every frame. Coalesce updates before crossing IPC.
    let titleTimer: NodeJS.Timeout | undefined;
    contents.on('page-title-updated', () => {
      titleTimer ??= setTimeout(() => {
        titleTimer = undefined;
        tab.title = contents.getTitle();
        this.places.titled(chat.profile, tab.url, tab.title);
        this.changed(chat);
      }, TITLE_UPDATE_MS);
    });
    contents.on('page-favicon-updated', (_event, candidates) => {
      const address = webAddress(contents.getURL());
      if (!address || faviconPage === address || faviconRequest) return;
      const request = new AbortController();
      faviconRequest = request;
      void loadFavicon(contents.session, candidates, request.signal).then((icon) => {
        if (faviconRequest !== request || request.signal.aborted) return;
        faviconRequest = undefined;
        if (!icon) return;
        faviconPage = address;
        if (this.places.setFavicon(chat.profile, address, icon)) this.changed(chat);
      });
    });
    contents.once('destroyed', () => {
      clearTimeout(titleTimer);
      faviconRequest?.abort();
    });
    contents.on('did-start-loading', () => this.changed(chat));
    contents.on('did-stop-loading', () => this.changed(chat));
    contents.on('did-fail-load', (_event, code, description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        tab.error = `The page could not be opened (${description}).`;
        this.changed(chat);
      }
    });
    contents.on('render-process-gone', () => {
      tab.error = 'The page stopped responding. Reload to try again.';
      this.release(tab);
      this.changed(chat);
    });
    if (tab.url) this.load(chat, tab, tab.url);
    this.trim();
    return view;
  }

  private load(chat: Conversation, tab: Tab, url: string) {
    const contents = tab.view?.webContents;
    if (!contents) return;
    tab.url = url;
    tab.error = undefined;
    if (this.cover?.tab === tab) this.cover = undefined;
    void contents.loadURL(url).catch(() => {
      // Chromium sends the useful main-frame error through did-fail-load. A superseded load is silent.
    });
    this.changed(chat);
  }

  private newTab(chat: Conversation) {
    this.detach();
    const tab = { id: randomUUID(), url: '', title: '' };
    chat.tabs.push(tab);
    chat.activeId = tab.id;
    return tab;
  }

  private hideAttachedView() {
    const view = this.attached;
    if (!view?.getVisible()) return;
    const wasFocused = !view.webContents.isDestroyed() && view.webContents.isFocused();
    view.setVisible(false);
    const window = this.window();
    if (wasFocused && window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.focus();
    }
  }

  private detach() {
    const view = this.attached;
    if (!view) return;
    forgetSnapshot(view.webContents);
    this.hideAttachedView();
    this.attached = undefined;
    const window = this.window();
    if (window && !window.isDestroyed()) {
      window.contentView.removeChildView(view);
    }
  }

  private release(tab: Tab) {
    if (this.cover?.tab === tab) this.cover = undefined;
    clearTimeout(tab.releaseTimer);
    tab.releaseTimer = undefined;
    const view = tab.view;
    if (!view) return;
    if (this.attached === view) this.detach();
    tab.view = undefined;
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  private trim() {
    const active = this.active();
    const tabs = [...this.conversations.values()].flatMap((chat) => chat.tabs);
    const background = tabs
      .filter((tab) => tab !== active && tab.view)
      .sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
    for (const tab of background.slice(BACKGROUND_PAGES)) this.release(tab);

    const surplus = [...this.conversations.values()].slice(0, -SAVED_CONVERSATIONS);
    for (const chat of surplus) {
      for (const tab of chat.tabs) this.release(tab);
      this.conversations.delete(chat.key);
    }
  }

  layout(key: string, tabId: string, bounds: BrowserBounds | null) {
    const chat = this.current;
    const tab = this.active(chat);
    const window = this.window();
    if (!window || window.isDestroyed() || !chat || chat.key !== key || tab?.id !== tabId) return;
    if (!bounds || !tab.url || tab.error) {
      // Keep the view at its last size while a menu or palette is in front of it.
      this.hideAttachedView();
      return;
    }
    const { width, height } = window.getContentBounds();
    const x = Math.max(0, Math.min(width, Math.round(bounds.x)));
    const y = Math.max(0, Math.min(height, Math.round(bounds.y)));
    const right = Math.min(width, Math.round(bounds.x + bounds.width));
    const bottom = Math.min(height, Math.round(bounds.y + bounds.height));
    if (right <= x || bottom <= y) {
      this.hideAttachedView();
      return;
    }
    const view = this.live(chat, tab);
    view.setBounds({ x, y, width: right - x, height: bottom - y });
    if (this.attached !== view) {
      this.detach();
      window.contentView.addChildView(view);
      this.attached = view;
    }
    if (!view.getVisible()) view.setVisible(true);
  }

  controlTarget(key: string) {
    const chat = this.current;
    const window = this.window();
    if (
      !chat ||
      chat.key !== key ||
      !window ||
      window.isDestroyed() ||
      !window.isVisible() ||
      window.isMinimized()
    )
      return;
    const tab = this.active(chat);
    return {
      tab,
      tabs: chat.tabs,
      visible: Boolean(tab?.view && tab.view === this.attached && tab.view.getVisible()),
    };
  }

  async snapshot(key: string, tabId: string) {
    const tab = this.active();
    if (
      this.current?.key !== key ||
      tab?.id !== tabId ||
      !tab.view?.getVisible() ||
      tab.view !== this.attached
    ) {
      return null;
    }
    const captured = tab.view.webContents
      .capturePage(undefined, { stayHidden: true })
      .catch(() => null);
    this.cover = { tab, image: captured };
    const image = await captured;
    return image && !image.isEmpty()
      ? `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`
      : null;
  }

  async action(key: string, action: BrowserAction) {
    const chat = this.current;
    if (!chat || chat.key !== key) return;
    const tab = this.active(chat);
    switch (action.type) {
      case 'ensure-tab':
        if (tab) return;
        this.newTab(chat);
        break;
      case 'new-tab':
        this.newTab(chat);
        break;
      case 'select':
        if (tab?.id === action.tabId || !chat.tabs.some(({ id }) => id === action.tabId)) return;
        this.detach();
        chat.activeId = action.tabId;
        break;
      case 'close': {
        const index = chat.tabs.findIndex(({ id }) => id === action.tabId);
        const closing = chat.tabs[index];
        if (!closing) return;
        this.release(closing);
        chat.tabs.splice(index, 1);
        if (closing === tab) chat.activeId = (chat.tabs[index] ?? chat.tabs[index - 1])?.id;
        break;
      }
      case 'navigate': {
        const address = addressFrom(action.address);
        if (!address) throw new Error('Enter an HTTP or HTTPS address without credentials.');
        const target = tab ?? this.newTab(chat);
        // A blank tab has no native renderer until it has somewhere to go.
        this.live(chat, target);
        this.load(chat, target, address);
        break;
      }
      case 'command': {
        if (!tab?.url) return;
        const { navigationHistory: history } = this.live(chat, tab).webContents;
        const contents = tab.view?.webContents;
        if (!contents) return;
        if (action.command === 'back' && history.canGoBack()) history.goBack();
        if (action.command === 'forward' && history.canGoForward()) history.goForward();
        if (action.command === 'stop') contents.stop();
        if (action.command === 'reload' || action.command === 'hard-reload') {
          const hadError = tab.error;
          tab.error = undefined;
          if (hadError) this.load(chat, tab, tab.url);
          else if (action.command === 'hard-reload') contents.reloadIgnoringCache();
          else contents.reload();
        }
        break;
      }
      case 'favorite':
        this.places.setFavorite(chat.profile, action.place, action.on);
        break;
      case 'forget':
        this.places.forget(chat.profile, action.url);
        break;
      case 'clear':
        if (action.data === 'history') {
          this.places.clearRecents(chat.profile);
          for (const other of this.conversations.values()) {
            if (other.profile !== chat.profile) continue;
            for (const page of other.tabs) page.view?.webContents.navigationHistory.clear();
          }
        } else if (action.data === 'cookies') {
          await this.partition(chat.profile).clearStorageData({ storages: ['cookies'] });
        } else {
          await this.partition(chat.profile).clearCache();
        }
        break;
      case 'open-external':
        if (tab?.url) await shell.openExternal(tab.url);
        break;
      case 'copy-image': {
        const cover = this.cover;
        const view = tab?.view;
        const image =
          view?.getVisible() && view === this.attached
            ? await view.webContents.capturePage()
            : cover && cover.tab === tab
              ? await cover.image
              : undefined;
        if (!image || image.isEmpty()) throw new Error('There is no page image to copy.');
        await clipboard.write([
          new ClipboardItem({
            'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }),
          }),
        ]);
        break;
      }
    }
    this.trim();
    this.changed(chat);
  }
}
