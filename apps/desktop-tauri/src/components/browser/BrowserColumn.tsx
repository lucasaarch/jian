import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { usePage, usePageOver } from '../../hooks/useBrowser';
import { addressOf } from '../../lib/addresses';
import { actOnPage, goToPage } from '../../platform/desktop';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import { ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';

/**
 * The page of a conversation, the one its agent reads, in the column it is put in. The page is not
 * of this document: what is here is its bar, and the place it is kept over.
 */
export function BrowserColumn({
  page,
  agentName,
  open,
  onClose,
}: {
  /** The conversation's page, as the gateway names it: its agent and its thread. */
  page: string;
  agentName: string;
  /** Whether the column is. */
  open: boolean;
  onClose: () => void;
}) {
  const { state, refresh } = usePage(page, open);
  const place = useRef<HTMLDivElement>(null);
  const picture = usePageOver(place, page, open && state !== null);
  const url = state?.url ?? '';

  // A toast is drawn under the page, so it is put beside it.
  useEffect(() => {
    const root = document.documentElement;
    if (!open || !state || !place.current) return;
    root.style.setProperty('--beside', `${place.current.offsetWidth}px`);
    return () => {
      root.style.removeProperty('--beside');
    };
  }, [open, state]);

  const act = (act: 'back' | 'forward' | 'reload' | 'stop') =>
    void actOnPage(page, act).then(refresh);
  const go = async (typed: string) => {
    const went = await goToPage(page, addressOf(typed)).catch(() => false);
    if (!went) toast.error('That is not a web address.');
    await refresh();
  };

  return (
    <>
      <ToolbarItem placement="start">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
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
          {state?.loading ? (
            <ToolbarButton icon={X} label="Stop loading" onClick={() => act('stop')} />
          ) : (
            <ToolbarButton
              icon={RotateCw}
              label="Reload"
              disabled={!state}
              onClick={() => act('reload')}
            />
          )}
          <Address key={page} url={url} onGo={(typed) => void go(typed)} />
        </div>
      </ToolbarItem>
      <ToolbarItem>
        <div className="flex items-center gap-0.5">
          <ToolbarButton
            icon={ExternalLink}
            label="Open in your browser"
            disabled={!webAddress(url)}
            onClick={() => void openLink(url)}
          />
          <ToolbarButton icon={X} label="Close browser" onClick={onClose} />
        </div>
      </ToolbarItem>
      <div ref={place} className="relative min-h-0 flex-1 overflow-hidden">
        {state ? null : (
          <div className="grid h-full place-items-center p-6 text-center">
            <div className="grid justify-items-center gap-3 text-muted">
              <Globe size={28} strokeWidth={1.25} aria-hidden="true" />
              <p className="max-w-64 text-sm leading-relaxed">
                No page is open. Type an address, or ask {agentName} to open one.
              </p>
            </div>
          </div>
        )}
        {picture ? <img src={picture} alt="" className="absolute inset-0 size-full" /> : null}
      </div>
    </>
  );
}

/** Where the page is, and where it is told to go. What is being typed is not written over. */
function Address({ url, onGo }: { url: string; onGo: (typed: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <form
      className="ml-1 min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed?.trim()) onGo(typed);
        (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      <input
        aria-label="Address"
        placeholder="Address"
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
