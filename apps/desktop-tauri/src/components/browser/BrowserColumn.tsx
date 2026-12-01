import { RotateCw, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { useBrowser, usePageOver, useTakesClose } from '../../hooks/useBrowser';
import { mac } from '../../lib/platform';
import { onBrowserKeys } from '../../platform/desktop';
import { Button } from '../Button';
import { ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ToolbarButton';
import { BrowserBar } from './BrowserBar';
import { BrowserStart } from './BrowserStart';
import { BrowserTabs } from './BrowserTabs';

/**
 * The browser of a conversation, whose tabs its agent reads, in the column it is put in. A page is
 * not of this document: what is here is what is around it, and the place it is kept over.
 */
export function BrowserColumn({
  conversation,
  agentName,
  open,
  onClose,
}: {
  /** As the gateway names its page: its agent and its thread. */
  conversation: string;
  agentName: string;
  /** Whether the column is. */
  open: boolean;
  onClose: () => void;
}) {
  const browser = useBrowser(conversation, open);
  const { state, front } = browser;
  const address = useRef<HTMLInputElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const error = state?.error ?? null;
  const shown = open && Boolean(front?.url) && !error;
  useTakesClose(open && Boolean(front));
  const picture = usePageOver(place, conversation, shown);

  // A toast is drawn under the page, so it is put beside it.
  useEffect(() => {
    const root = document.documentElement;
    if (!shown || !place.current) return;
    root.style.setProperty('--beside', `${place.current.offsetWidth}px`);
    return () => {
      root.style.removeProperty('--beside');
    };
  }, [shown]);

  // The keys a page has come back as keys, so what they do is decided in one place.
  useEffect(() => {
    const off = onBrowserKeys((key, shiftKey) => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          shiftKey,
          metaKey: mac,
          ctrlKey: !mac,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    return () => void off.then((stop) => stop()).catch(() => undefined);
  }, []);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!open || event.defaultPrevented || event.altKey) return;
    if (!(mac ? event.metaKey : event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey) {
      if (key !== 't') return;
      browser.reopen();
    } else if (key === 't') browser.newTab();
    else if (key === 'w' && front) browser.close(front.id);
    else if (key === 'l') address.current?.focus();
    else if (key === 'r' && front?.url) browser.act('reload');
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  return (
    <>
      <ToolbarItem placement="start">
        <BrowserTabs
          tabs={state?.tabs ?? []}
          active={state?.active ?? null}
          agentName={agentName}
          onSelect={browser.select}
          onClose={browser.close}
          onNew={browser.newTab}
        />
      </ToolbarItem>
      <ToolbarItem>
        <ToolbarButton icon={X} label="Close browser" onClick={onClose} />
      </ToolbarItem>
      <BrowserBar
        conversation={conversation}
        agentName={agentName}
        browser={browser}
        addressRef={address}
      />
      <div ref={place} className="relative min-h-0 flex-1 overflow-hidden">
        {error ? (
          <div role="alert" className="grid h-full place-items-center p-6 text-center">
            <div className="grid justify-items-center gap-3">
              <p className="text-sm font-medium">This page could not be opened</p>
              <p className="max-w-72 text-sm leading-relaxed text-muted wrap-anywhere">{error}</p>
              <Button type="button" size="sm" onClick={() => browser.act('reload')}>
                <RotateCw size={14} aria-hidden="true" />
                Try again
              </Button>
            </div>
          </div>
        ) : state && !front?.url && !front?.loading ? (
          <BrowserStart
            key={`${conversation} ${state.active}`}
            conversation={conversation}
            agentName={agentName}
            browser={browser}
          />
        ) : null}
        {picture ? <img src={picture} alt="" className="absolute inset-0 size-full" /> : null}
      </div>
    </>
  );
}
