'use client';

import { Menu } from '@base-ui/react/menu';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Cookie,
  Copy,
  Database,
  Ellipsis,
  ExternalLink,
  Globe,
  History,
  RefreshCcw,
  RotateCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import {
  Action,
  ConfirmDialog,
  HoverTip,
  iconButton,
  MenuDivider,
  MenuEntry,
  menuPopup,
  Overlay,
  OverlayActions,
  OverlayHeading,
  RowInput,
} from '../../kit';
import { useInspectorToolbarLeading } from './inspector-host';

type CookieSource = { id: string; name: string };

/** Browser navigation sits in the Inspector toolbar, beside its other leading actions. */
export function BrowserNavigationControls({
  canBack,
  canForward,
  loading,
  onCommand,
}: {
  canBack: boolean;
  canForward: boolean;
  loading: boolean;
  onCommand: (command: 'back' | 'forward' | 'reload' | 'stop') => void;
}) {
  return (
    <>
      <HoverTip tip="Back" side="bottom" align="center">
        <button
          type="button"
          className={iconButton}
          aria-label="Browser back"
          disabled={!canBack}
          onClick={() => onCommand('back')}
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </button>
      </HoverTip>
      <HoverTip tip="Forward" side="bottom" align="center">
        <button
          type="button"
          className={iconButton}
          aria-label="Browser forward"
          disabled={!canForward}
          onClick={() => onCommand('forward')}
        >
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </HoverTip>
      <HoverTip tip={loading ? 'Stop loading' : 'Reload'} side="bottom" align="center">
        <button
          type="button"
          className={iconButton}
          aria-label={loading ? 'Stop loading page' : 'Reload page'}
          onClick={() => onCommand(loading ? 'stop' : 'reload')}
        >
          {loading ? <X size={15} aria-hidden="true" /> : <RotateCw size={15} aria-hidden="true" />}
        </button>
      </HoverTip>
    </>
  );
}

/** Bringing logins in is the owner's decision, and what the agents can then do is said first. */
function ImportCookies({
  source,
  host,
  run,
  close,
}: {
  source: CookieSource | undefined;
  host: string | undefined;
  run: (scope: 'site' | 'all') => Promise<void>;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const go = (scope: 'site' | 'all') => {
    setBusy(true);
    void run(scope).finally(() => {
      setBusy(false);
      close();
    });
  };
  return (
    <Overlay
      open={Boolean(source)}
      onOpenChange={(open) => !open && !busy && close()}
      title={`Import cookies from ${source?.name ?? 'a browser'}`}
      size="form"
    >
      <div className="grid gap-5 overlay-body">
        <OverlayHeading>
          <div className="grid gap-1.5">
            <h2 className="text-lg font-semibold tracking-tight">
              Import cookies from {source?.name}
            </h2>
          </div>
        </OverlayHeading>
        <p className="text-sm leading-relaxed text-muted">
          This copies your logins into this agent's browser. It stays signed in as you, and an agent
          using this browser can act on those sites in your name. macOS may ask you to allow access
          first.
        </p>
        <OverlayActions>
          <Action tone="quiet" onClick={close} disabled={busy}>
            Cancel
          </Action>
          <Action tone="outline" onClick={() => go('all')} disabled={busy}>
            All sites
          </Action>
          {host && (
            <Action tone="primary" onClick={() => go('site')} busy={busy}>
              Only {host}
            </Action>
          )}
        </OverlayActions>
      </div>
    </Overlay>
  );
}

/** Back, forward, reload, the address and the rest behind a menu, all at the address's height. */
type Clearing = 'history' | 'cookies' | 'cache';

/** What each kind of clearing asks before it happens: none can be taken back. */
const CLEARING: Record<Clearing, { title: string; detail: string; done: string }> = {
  history: {
    title: 'Clear browsing history',
    detail: "This forgets the recent sites of this agent's browser, in all its conversations.",
    done: 'Browsing history cleared',
  },
  cookies: {
    title: 'Clear cookies',
    detail: "This signs this agent's browser out of every site, in all its conversations.",
    done: 'Cookies cleared',
  },
  cache: {
    title: 'Clear cache',
    detail:
      "This removes what this agent's browser saved to load sites faster. Pages load slower for a while.",
    done: 'Cache cleared',
  },
};

export function BrowserToolbarActions({
  url,
  favorite,
  onCommand,
  onFavorite,
  onScreenshot,
  onClear,
  onOpenExternal,
  cookieSources,
  onImportCookies,
}: {
  url: string;
  favorite: boolean;
  onCommand: (command: 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop') => void;
  onFavorite: (on: boolean) => void;
  onScreenshot: () => Promise<boolean>;
  onClear: (what: 'history' | 'cookies' | 'cache') => Promise<void>;
  onOpenExternal: () => void;
  cookieSources: () => Promise<CookieSource[]>;
  onImportCookies: (
    source: string,
    scope: 'site' | 'all',
  ) => Promise<{ imported: number; skipped: number }>;
}) {
  const target = useInspectorToolbarLeading();
  const [sources, setSources] = useState<CookieSource[]>([]);
  const [importing, setImporting] = useState<CookieSource>();
  const [clearing, setClearing] = useState<Clearing>();
  // Kept while the dialog fades out, so its words do not change on the way.
  const lastClearing = useRef<Clearing>('cookies');
  if (clearing) lastClearing.current = clearing;
  const shownClearing = CLEARING[lastClearing.current];
  const clear = async (what: Clearing, done: string) => {
    try {
      await onClear(what);
      toast.success(done);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'That could not be cleared');
    }
  };
  const host = (() => {
    try {
      return url ? new URL(url).hostname : undefined;
    } catch {
      return undefined;
    }
  })();
  return target
    ? createPortal(
        <>
          <button
            type="button"
            className={iconButton}
            aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
            aria-pressed={favorite}
            disabled={!url}
            onClick={() => onFavorite(!favorite)}
          >
            <Star size={15} className={favorite ? 'fill-current text-ink' : ''} />
          </button>
          <Menu.Root
            onOpenChange={(open) => {
              if (open) void cookieSources().then(setSources);
            }}
          >
            <Menu.Trigger aria-label="Browser options" className={iconButton}>
              <Ellipsis size={15} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
                <Menu.Popup className={`${menuPopup} min-w-56`}>
                  <MenuEntry
                    icon={<Camera size={14} />}
                    disabled={!url}
                    onClick={() =>
                      void onScreenshot().then((taken) =>
                        taken
                          ? toast.success('Screenshot copied to the clipboard')
                          : toast.error('The page could not be captured'),
                      )
                    }
                  >
                    Take screenshot
                  </MenuEntry>
                  <MenuDivider />
                  <MenuEntry
                    icon={<RefreshCcw size={14} />}
                    disabled={!url}
                    onClick={() => onCommand('hard-reload')}
                  >
                    Hard reload
                  </MenuEntry>
                  <MenuEntry
                    icon={<Copy size={14} />}
                    disabled={!url}
                    onClick={() => void navigator.clipboard.writeText(url)}
                  >
                    Copy current URL
                  </MenuEntry>
                  <MenuEntry
                    icon={<ExternalLink size={14} />}
                    disabled={!url}
                    onClick={onOpenExternal}
                  >
                    Open in default browser
                  </MenuEntry>
                  <MenuDivider />
                  <MenuEntry
                    icon={<History size={14} />}
                    onClick={() => setClearing('history')}
                    danger
                  >
                    Clear browsing history
                  </MenuEntry>
                  <MenuEntry
                    icon={<Trash2 size={14} />}
                    onClick={() => setClearing('cookies')}
                    danger
                  >
                    Clear cookies
                  </MenuEntry>
                  <MenuEntry
                    icon={<Database size={14} />}
                    onClick={() => setClearing('cache')}
                    danger
                  >
                    Clear cache
                  </MenuEntry>
                  {sources.length > 0 && <MenuDivider />}
                  {sources.map((source) => (
                    <MenuEntry
                      key={source.id}
                      icon={<Cookie size={14} />}
                      onClick={() => setImporting(source)}
                    >
                      Import cookies from {source.name}
                    </MenuEntry>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
          <ConfirmDialog
            open={clearing !== undefined}
            onOpenChange={(open) => !open && setClearing(undefined)}
            title={shownClearing.title}
            phrase={clearing ?? ''}
            action={shownClearing.title}
            run={() => {
              if (clearing) void clear(clearing, CLEARING[clearing].done);
              setClearing(undefined);
            }}
          >
            {shownClearing.detail}
          </ConfirmDialog>
          <ImportCookies
            source={importing}
            host={host}
            close={() => setImporting(undefined)}
            run={async (scope) => {
              if (!importing) return;
              try {
                const { imported, skipped } = await onImportCookies(importing.id, scope);
                toast.success(
                  `Imported ${imported} cookies from ${importing.name}${skipped ? `; ${skipped} refused` : ''}`,
                );
              } catch (failure) {
                toast.error(failure instanceof Error ? failure.message : 'The import failed');
              }
            }}
          />
        </>,
        target,
      )
    : null;
}

/** The address row follows the Inspector toolbar and shares the terminal tabs' compact height. */
export function BrowserToolbar({
  url,
  enabled,
  onNavigate,
}: {
  url: string;
  enabled: boolean;
  onNavigate: (address: string) => void;
}) {
  const [address, setAddress] = useState(url);
  const field = useRef<HTMLInputElement>(null);
  const label = useId();
  useEffect(() => {
    setAddress(url);
    if (enabled && !url) field.current?.focus();
  }, [enabled, url]);
  return (
    <form
      data-inspector-head="header"
      className="flex h-10 min-w-0 shrink-0 items-center gap-2 border-b border-glass-edge px-(--inspector-inset) pb-2"
      onSubmit={(event) => {
        event.preventDefault();
        onNavigate(address);
      }}
    >
      <label id={label} htmlFor={`${label}-address`} className="sr-only">
        Browser address
      </label>
      <div className="relative min-w-0 flex-1">
        <RowInput
          ref={field}
          id={`${label}-address`}
          disabled={!enabled}
          labelledBy={label}
          className="w-full rounded-full pl-9"
          value={address}
          placeholder="Search or enter URL"
          onChange={(event) => setAddress(event.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <Search
          size={15}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
        />
      </div>
    </form>
  );
}

type Place = { url: string; title: string };
const RECENT_LIMIT = 8;
const hostOf = (url: string) => {
  try {
    return new URL(url).host + new URL(url).pathname.replace(/\/$/, '');
  } catch {
    return url;
  }
};

/** A page to go back to: its name, where it is, and on hover the way to keep or drop it. */
function PlaceRow({
  place,
  favorite,
  onOpen,
  onFavorite,
  onForget,
}: {
  place: Place;
  favorite: boolean;
  onOpen: () => void;
  onFavorite: () => void;
  onForget?: () => void;
}) {
  return (
    <li className="group relative flex min-w-0 items-center rounded-lg transition-colors hover:bg-glass-hover">
      <button
        type="button"
        onClick={onOpen}
        className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-lg pr-16 pl-2.5 text-left text-[13px]"
      >
        <Globe size={14} className="shrink-0 text-muted" aria-hidden="true" />
        <span className="min-w-0 shrink-0 max-w-[55%] truncate text-ink">
          {place.title || hostOf(place.url)}
        </span>
        <span className="min-w-0 truncate text-xs text-muted">{hostOf(place.url)}</span>
      </button>
      <span className="absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          aria-label={
            favorite ? `Remove ${place.title} from favorites` : `Add ${place.title} to favorites`
          }
          className="grid size-6 place-items-center rounded-full text-muted transition-colors hover:text-ink"
          onClick={onFavorite}
        >
          <Star size={13} className={favorite ? 'fill-current text-ink' : ''} />
        </button>
        {onForget && (
          <button
            type="button"
            aria-label={`Remove ${place.title} from recents`}
            className="grid size-6 place-items-center rounded-full text-muted transition-colors hover:text-ink"
            onClick={onForget}
          >
            <X size={13} />
          </button>
        )}
      </span>
    </li>
  );
}

/** A new tab: where to go, and the pages the owner keeps coming back to. */
export function BrowserStart({
  places,
  onNavigate,
  onFavorite,
  onForget,
}: {
  places: { favorites: Place[]; recents: Place[] };
  onNavigate: (address: string) => void;
  onFavorite: (on: boolean, place: Place) => void;
  onForget: (url: string) => void;
}) {
  const section = 'min-w-0 px-2.5 pb-1 text-xs text-muted';
  return (
    <div className="absolute inset-0 overflow-x-hidden overflow-y-auto px-8 pt-16 pb-10">
      <div className="mx-auto grid w-full min-w-0 max-w-md gap-6">
        {places.favorites.length > 0 && (
          <section aria-label="Favorites" className="min-w-0">
            <h3 className={section}>Favorites</h3>
            <ul className="grid max-h-64 min-w-0 gap-0.5 overflow-y-auto overscroll-contain">
              {places.favorites.map((place) => (
                <PlaceRow
                  key={place.url}
                  place={place}
                  favorite
                  onOpen={() => onNavigate(place.url)}
                  onFavorite={() => onFavorite(false, place)}
                />
              ))}
            </ul>
          </section>
        )}
        {places.recents.length > 0 && (
          <section aria-label="Recents" className="min-w-0">
            <h3 className={section}>Recents</h3>
            <ul className="grid min-w-0 gap-0.5">
              {places.recents.slice(0, RECENT_LIMIT).map((place) => (
                <PlaceRow
                  key={place.url}
                  place={place}
                  favorite={false}
                  onOpen={() => onNavigate(place.url)}
                  onFavorite={() => onFavorite(true, place)}
                  onForget={() => onForget(place.url)}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
