import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RefObject, useEffect, useLayoutEffect, useState } from 'react';
import { toast } from 'sonner';
import { addressOf } from '../lib/addresses';
import {
  type BrowserAct,
  type BrowserClearing,
  type BrowserPlace,
  browserAct,
  browserGo,
  browserPlaces,
  browserState,
  cancelDownload,
  clearBrowser,
  closeBrowserTab,
  cookieSources,
  copyBrowserPicture,
  forgetBrowserPlace,
  forgetDownloads,
  hideBrowser,
  importCookies,
  newBrowserTab,
  openDownload,
  reopenBrowserTab,
  revealDownload,
  type Spot,
  selectBrowserTab,
  setBrowserFavorite,
  showBrowser,
  takeBrowserClose,
} from '../platform/desktop';
import { messageOf } from './threadKeys';

/** What is drawn over the page is drawn under it: it is of the system, and not of this document. */
const OVER = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]';
/** For as long as a column takes to settle, its place is looked at on every frame. */
const SETTLING_MS = 600;
/** The pages go on by themselves and by the agent, and are asked rather than heard from. */
const LOOK_EVERY_MS = 400;

const keys = {
  state: (conversation: string) => ['browser', conversation, 'state'] as const,
  places: (conversation: string) => ['browser', conversation, 'places'] as const,
};

const cleared: Record<BrowserClearing, string> = {
  history: 'Browsing history cleared',
  cookies: 'Cookies cleared',
  cache: 'Cache cleared',
};

const there = (found: boolean) => {
  if (!found) toast.error('That file is not there any more.');
};

/** A conversation's browser, as it goes on by itself, by the agent and by the person. */
export function useBrowser(conversation: string, open: boolean) {
  const client = useQueryClient();
  const { data: state } = useQuery({
    queryKey: keys.state(conversation),
    queryFn: () => browserState(conversation),
    enabled: open,
    refetchInterval: LOOK_EVERY_MS,
    retry: false,
  });
  const refresh = () =>
    client.invalidateQueries({ queryKey: ['browser', conversation], refetchType: 'active' });
  const then = (done: Promise<unknown>) =>
    void done.then(refresh, (error: unknown) => toast.error(messageOf(error)));

  return {
    state,
    front: state?.tabs.find(({ id }) => id === state.active),
    refresh,
    go: (typed: string) =>
      then(
        browserGo(conversation, addressOf(typed)).then((went) => {
          if (!went) toast.error('That is not a web address.');
        }),
      ),
    act: (act: BrowserAct) => then(browserAct(conversation, act)),
    newTab: () => then(newBrowserTab(conversation)),
    select: (tab: number) => then(selectBrowserTab(conversation, tab)),
    reopen: () => then(reopenBrowserTab(conversation)),
    cancelDownload: (id: number) => then(cancelDownload(id)),
    openDownload: (id: number) => then(openDownload(id).then(there)),
    revealDownload: (id: number) => then(revealDownload(id).then(there)),
    forgetDownloads: () => then(forgetDownloads(conversation)),
    close: (tab: number) => then(closeBrowserTab(conversation, tab)),
    setFavorite: (place: BrowserPlace | null, on: boolean) =>
      then(setBrowserFavorite(conversation, place, on)),
    forget: (url: string) => then(forgetBrowserPlace(conversation, url)),
    copyPicture: () =>
      then(
        copyBrowserPicture(conversation).then((copied) =>
          copied
            ? toast.success('A picture of the page was copied')
            : toast.error('No picture of the page could be taken'),
        ),
      ),
    clear: (what: BrowserClearing) =>
      then(clearBrowser(conversation, what).then(() => toast.success(cleared[what]))),
  };
}

/** What a new tab offers. Read again each time there is one. */
export const usePlaces = (conversation: string) =>
  useQuery({
    queryKey: keys.places(conversation),
    queryFn: () => browserPlaces(conversation),
    staleTime: 0,
    gcTime: 0,
  }).data;

export const useCookieSources = () =>
  useQuery({
    queryKey: ['browser', 'cookie-sources'],
    queryFn: cookieSources,
    staleTime: 60_000,
    retry: false,
  }).data ?? [];

export const useImportCookies = (conversation: string) =>
  useMutation({
    mutationFn: ({ source, site }: { source: string; site: string | null }) =>
      importCookies(conversation, source, site),
  });

/** Whether something is open over the app, as a menu or a dialog. */
function useOver(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const look = () => setOver(document.querySelector(OVER) !== null);
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);
  return over;
}

/** While it can be, what closes the window closes the tab in front instead: of the app's keys or a page's. */
export function useTakesClose(can: boolean) {
  const taken = !useOver() && can;
  useEffect(() => {
    if (!taken) return;
    void takeBrowserClose(true).catch(() => undefined);
    return () => void takeBrowserClose(false).catch(() => undefined);
  }, [taken]);
}

/** The part of the document that the app is drawn in. What opens over it is beside that part. */
function appOf(element: HTMLElement): HTMLElement {
  let app = element;
  while (app.parentElement && app.parentElement !== document.body) app = app.parentElement;
  return app;
}

/** Cuts a hole in the app, through which what is under the document is seen. */
function cut(element: HTMLElement, { left, top, width, height }: Spot) {
  const app = appOf(element);
  const from = app.getBoundingClientRect();
  const [x, y] = [left - from.left, top - from.top].map((at) => `${at}px`);
  const [right, bottom] = [left - from.left + width, top - from.top + height].map(
    (at) => `${at}px`,
  );
  app.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x} ${y}, ${right} ${y}, ${right} ${bottom}, ${x} ${bottom}, ${x} ${y})`;
  document.documentElement.classList.add('page-under');
}

function mend(app: HTMLElement) {
  app.style.clipPath = '';
  document.documentElement.classList.remove('page-under');
}

/**
 * Keeps the page in front over `element` while `shown`. What is open over the app would be drawn
 * under it, so it goes under the app for as long, and is seen through a hole in it: as it is, and
 * with nothing drawn anew.
 */
export function usePageOver(
  element: RefObject<HTMLElement | null>,
  conversation: string,
  shown: boolean,
) {
  const under = useOver() && shown;

  useLayoutEffect(() => {
    const target = element.current;
    if (!shown || !target) return;
    let last = '';
    let frame = 0;
    let until = 0;
    let current = true;
    const spot = (): Spot => {
      const { left, top, width, height } = target.getBoundingClientRect();
      return { left, top, width, height };
    };
    const follow = () => {
      const at = spot();
      const now = Object.values(at).join();
      if (now !== last && at.width > 0 && at.height > 0) {
        last = now;
        if (under) cut(target, at);
        void showBrowser(conversation, at, under).then(
          () => {
            // Once it is over the app again there is something in the hole.
            if (!under) requestAnimationFrame(() => current && mend(appOf(target)));
          },
          () => undefined,
        );
      }
      frame = performance.now() < until ? requestAnimationFrame(follow) : 0;
    };
    const settle = () => {
      until = performance.now() + SETTLING_MS;
      if (!frame) follow();
    };
    if (under) {
      cut(target, spot());
      // The hole is drawn first, or for a frame the page would be behind the app with no way to see it.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          settle();
        });
      });
    } else settle();
    const observer = new ResizeObserver(() => settle());
    observer.observe(target);
    window.addEventListener('resize', settle);
    return () => {
      current = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', settle);
    };
  }, [element, conversation, shown, under]);

  useEffect(() => {
    const target = element.current;
    if (!shown || !target) {
      void hideBrowser().catch(() => undefined);
      return;
    }
    const app = appOf(target);
    return () => {
      mend(app);
      void hideBrowser().catch(() => undefined);
    };
  }, [element, shown]);
}
