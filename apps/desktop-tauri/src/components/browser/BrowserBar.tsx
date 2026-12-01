import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Cookie,
  Copy,
  Database,
  ExternalLink,
  History,
  RefreshCcw,
  RotateCw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { type RefObject, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type useBrowser, useCookieSources } from '../../hooks/useBrowser';
import { mac } from '../../lib/platform';
import type { BrowserClearing, CookieSource } from '../../platform/desktop';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { ToolbarButton } from '../ToolbarButton';
import { BrowserDownloads } from './BrowserDownloads';
import { ImportCookies } from './ImportCookies';

/** What each clearing asks before it is done: none can be taken back. */
const clearings: Record<BrowserClearing, { title: string; text: (agent: string) => string }> = {
  history: {
    title: 'Clear browsing history',
    text: (agent) =>
      `The recent pages of ${agent}'s browser are forgotten, in all its conversations. Favorites stay.`,
  },
  cookies: {
    title: 'Clear cookies',
    text: (agent) =>
      `${agent}'s browser is signed out of every site, in all its conversations, and what sites keep in it is gone.`,
  },
  cache: {
    title: 'Clear cache',
    text: (agent) =>
      `What ${agent}'s browser keeps to load sites faster is gone. Pages load slower for a while.`,
  },
};

/** Where the page in front is, and what can be done with it. */
export function BrowserBar({
  conversation,
  agentName,
  browser,
  addressRef,
}: {
  conversation: string;
  agentName: string;
  browser: ReturnType<typeof useBrowser>;
  addressRef: RefObject<HTMLInputElement | null>;
}) {
  const { state, front, act } = browser;
  const sources = useCookieSources();
  const [clearing, setClearing] = useState<BrowserClearing | null>(null);
  const [source, setSource] = useState<CookieSource | null>(null);
  // Kept while the dialog goes, so its words do not change on the way.
  const asked = useRef<BrowserClearing>('history');
  if (clearing) asked.current = clearing;
  const url = front?.url ?? '';
  const failed = Boolean(state?.error);
  const page = Boolean(url) && !failed;

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-glass-edge px-2 pb-2">
      <ToolbarButton
        icon={ArrowLeft}
        label="Back in the page"
        disabled={!state?.canGoBack}
        onClick={() => act('back')}
      />
      <ToolbarButton
        icon={ArrowRight}
        label="Forward in the page"
        disabled={!state?.canGoForward}
        onClick={() => act('forward')}
      />
      {front?.loading ? (
        <ToolbarButton icon={X} label="Stop loading" onClick={() => act('stop')} />
      ) : (
        <ToolbarButton
          icon={RotateCw}
          label="Reload"
          shortcut={mac ? '⌘R' : 'Ctrl+R'}
          disabled={!url}
          onClick={() => act('reload')}
        />
      )}
      <Address
        key={`${conversation} ${state?.active}`}
        url={url}
        inputRef={addressRef}
        onGo={browser.go}
      />
      <button
        type="button"
        aria-label={state?.favorite ? 'Remove from favorites' : 'Add to favorites'}
        title={state?.favorite ? 'Remove from favorites' : 'Add to favorites'}
        aria-pressed={state?.favorite ?? false}
        disabled={!page}
        onClick={() => browser.setFavorite(null, !state?.favorite)}
        className="grid size-7 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-35 aria-pressed:text-ink"
      >
        <Star
          size={16}
          strokeWidth={1.5}
          aria-hidden="true"
          className={state?.favorite ? 'fill-current' : ''}
        />
      </button>
      <BrowserDownloads browser={browser} />
      <ActionMenu
        small
        label="Browser options"
        actions={[
          {
            label: 'Copy a picture of the page',
            icon: Camera,
            disabled: !page,
            onSelect: browser.copyPicture,
          },
          {
            label: 'Copy address',
            icon: Copy,
            disabled: !url,
            onSelect: () =>
              void navigator.clipboard.writeText(url).then(
                () => toast.success('The address was copied'),
                () => toast.error('The address could not be copied'),
              ),
          },
          {
            label: 'Open in your browser',
            icon: ExternalLink,
            disabled: !webAddress(url),
            onSelect: () => void openLink(url),
          },
          {
            label: 'Reload without the cache',
            icon: RefreshCcw,
            disabled: !page,
            onSelect: () => act('reloadAll'),
          },
          ...sources.map((from, index) => ({
            label: `Import cookies from ${from.name}…`,
            icon: Cookie,
            divided: index === 0,
            onSelect: () => setSource(from),
          })),
          {
            label: 'Clear browsing history…',
            icon: History,
            divided: true,
            danger: true,
            onSelect: () => setClearing('history'),
          },
          {
            label: 'Clear cookies…',
            icon: Trash2,
            danger: true,
            onSelect: () => setClearing('cookies'),
          },
          {
            label: 'Clear cache…',
            icon: Database,
            danger: true,
            onSelect: () => setClearing('cache'),
          },
        ]}
      />
      <ConfirmDialog
        open={clearing !== null}
        title={clearings[asked.current].title}
        text={clearings[asked.current].text(agentName)}
        action={clearings[asked.current].title}
        onConfirm={() => {
          if (clearing) browser.clear(clearing);
          setClearing(null);
        }}
        onOpenChange={(open) => {
          if (!open) setClearing(null);
        }}
      />
      <ImportCookies
        conversation={conversation}
        agentName={agentName}
        url={url}
        source={source}
        onClose={() => setSource(null)}
        onImported={() => {
          if (page) act('reload');
        }}
      />
    </div>
  );
}

/** Where the page is, and where it is told to go. What is being typed is not written over. */
function Address({
  url,
  inputRef,
  onGo,
}: {
  url: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onGo: (typed: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <form
      className="mx-1 min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed?.trim()) onGo(typed);
        inputRef.current?.blur();
      }}
    >
      <input
        ref={inputRef}
        aria-label="Address"
        placeholder="Search or type an address"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        value={typed ?? url}
        onFocus={(event) => {
          setTyped(url);
          event.currentTarget.select();
        }}
        onChange={(event) => setTyped(event.currentTarget.value)}
        onBlur={() => setTyped(null)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // Or it would close the column too.
          event.stopPropagation();
          event.currentTarget.blur();
        }}
        className="h-7 w-full truncate rounded-full bg-glass-hover px-3 text-xs text-ink outline-none transition-colors placeholder:text-muted hover:bg-glass-press focus:bg-glass-press focus-visible:outline-2 focus-visible:outline-accent"
      />
    </form>
  );
}
