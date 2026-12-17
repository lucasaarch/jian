import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type {
  BrowserAction,
  BrowserScope,
  BrowserState,
  InspectorBrowserBridge,
} from '../../../../shared/browser';
import { mac } from '../../../lib/window/platform';
import { ToolbarItem } from '../../shell/slots';
import { BrowserStart } from './BrowserStart';
import { BrowserTabs } from './BrowserTabs';
import { BrowserToolbar } from './BrowserToolbar';
import { ImportCookiesDialog } from './ImportCookiesDialog';
import { useBrowserViewport } from './useBrowserViewport';

export function BrowserPanel({
  bridge,
  scope,
  state,
  error,
  visible,
  run,
}: {
  bridge: InspectorBrowserBridge;
  scope: BrowserScope;
  state: BrowserState;
  error?: string;
  visible: boolean;
  run: (action: BrowserAction) => Promise<boolean>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const tabsBar = useRef<HTMLDivElement>(null);
  const focusNewTab = useRef(false);
  const tab = state.tabs.find(({ id }) => id === state.activeId);
  const activeTabId = tab?.id;
  const url = tab?.url ?? '';
  const [copied, setCopied] = useState(false);
  const [importCookiesOpen, setImportCookiesOpen] = useState(false);
  const { viewport, picture } = useBrowserViewport(
    bridge,
    state.key,
    tab?.id,
    visible && Boolean(url) && !state.error,
  );

  useEffect(() => {
    // An unopened conversation needs no browser tabs until the Inspector shows it.
    if (visible && !activeTabId) void run({ type: 'ensure-tab' });
  }, [visible, activeTabId, run]);

  function navigate(address: string) {
    setCopied(false);
    void run({ type: 'navigate', address });
  }

  function newTab() {
    setCopied(false);
    focusNewTab.current = true;
    void run({ type: 'new-tab' }).then((opened) => {
      if (!opened) focusNewTab.current = false;
    });
  }

  useLayoutEffect(() => {
    if (focusNewTab.current && tab?.id) {
      focusNewTab.current = false;
      input.current?.focus();
    }
  }, [tab?.id]);

  const handleShortcut = useEffectEvent((key: string, shift: boolean, fromPage: boolean) => {
    if (!shift && key === 'l') input.current?.focus();
    else if (!shift && key === 't') newTab();
    else if (!shift && key === 'w' && tab) void run({ type: 'close', tabId: tab.id });
    else if (key === 'r') void run({ type: 'command', command: shift ? 'hard-reload' : 'reload' });
    else if (fromPage) {
      // Navigation and palette shortcuts still belong to Jian while a site owns keyboard focus.
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          shiftKey: shift,
          metaKey: mac,
          ctrlKey: !mac,
        }),
      );
      return false;
    } else return false;
    return true;
  });

  useEffect(() => {
    if (!visible) return;
    const stop = bridge.onShortcut(({ key, shift }) => handleShortcut(key, shift, true));
    const browserKeys = (event: KeyboardEvent) => {
      const focused = document.activeElement;
      if (
        event.defaultPrevented ||
        event.altKey ||
        (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
        !(panel.current?.contains(focused) || tabsBar.current?.contains(focused))
      )
        return;
      if (handleShortcut(event.key.toLowerCase(), event.shiftKey, false)) event.preventDefault();
    };
    window.addEventListener('keydown', browserKeys);
    return () => {
      stop();
      window.removeEventListener('keydown', browserKeys);
    };
  }, [bridge, visible]);

  return (
    <section
      ref={panel}
      aria-label="Jian Browser"
      className="flex min-h-0 flex-1 flex-col border-t border-glass-edge"
    >
      <ToolbarItem placement="start">
        <BrowserTabs
          ref={tabsBar}
          tabs={state.tabs}
          activeId={activeTabId}
          onNew={newTab}
          onSelect={(tabId) => {
            setCopied(false);
            void run({ type: 'select', tabId });
          }}
          onClose={(tabId) => void run({ type: 'close', tabId })}
        />
      </ToolbarItem>
      {tab ? (
        <BrowserToolbar
          key={tab.id}
          input={input}
          url={url}
          canBack={state.canBack}
          canForward={state.canForward}
          loading={state.loading}
          favorite={state.favorite}
          runCommand={(command) => void run({ type: 'command', command })}
          onNavigate={navigate}
          onFavorite={() => void run({ type: 'favorite', place: tab, on: !state.favorite })}
          onExternal={() => void run({ type: 'open-external' })}
          onScreenshot={() => void run({ type: 'copy-image' }).then(setCopied)}
          onClear={(data) => run({ type: 'clear', data })}
          onImportCookies={() => setImportCookiesOpen(true)}
        />
      ) : null}
      <ImportCookiesDialog
        bridge={bridge}
        scope={scope}
        url={url}
        open={importCookiesOpen}
        onOpenChange={setImportCookiesOpen}
        onImported={() => {
          if (url) void run({ type: 'command', command: 'reload' });
        }}
      />
      {(error || state.error) && (
        <p role="alert" className="border-b border-glass-edge px-3 py-2 text-xs text-bad">
          {error || state.error}
        </p>
      )}
      {copied && (
        <p role="status" className="border-b border-glass-edge px-3 py-1.5 text-xs text-muted">
          Page screenshot copied.
        </p>
      )}
      <div ref={viewport} className="relative min-h-0 flex-1 overflow-hidden">
        {picture ? (
          <img
            src={picture}
            alt=""
            className="pointer-events-none absolute inset-0 size-full object-cover"
          />
        ) : null}
        {!url ? (
          <BrowserStart
            favorites={state.favorites}
            recents={state.recents}
            onNavigate={navigate}
            onFavorite={(place, on) => void run({ type: 'favorite', place, on })}
            onForget={(address) => void run({ type: 'forget', url: address })}
          />
        ) : null}
      </div>
    </section>
  );
}
