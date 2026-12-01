import { Bot, Globe, LoaderCircle, Plus, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { placeOf } from '../../lib/addresses';
import { mac } from '../../lib/platform';
import type { BrowserTab } from '../../platform/desktop';
import { ToolbarButton } from '../ToolbarButton';

const nameOf = ({ title, url }: BrowserTab) => title || placeOf(url) || 'New tab';

/** The tabs of a conversation's browser, in the column's toolbar. */
export function BrowserTabs({
  tabs,
  active,
  agentName,
  onSelect,
  onClose,
  onNew,
}: {
  tabs: BrowserTab[];
  agentName: string;
  active: number | null;
  onSelect: (tab: number) => void;
  onClose: (tab: number) => void;
  onNew: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // However many there are, the one in front is there to be seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is looked for again as they change.
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected=true]')
      // With what closes it, which is beside it.
      ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  const at = tabs.findIndex(({ id }) => id === active);
  const move = (by: number) => {
    const next = tabs[(at + by + tabs.length) % tabs.length];
    if (next) onSelect(next.id);
  };

  return (
    <div data-tauri-drag-region="" className="flex h-full min-w-0 flex-1 items-center gap-1">
      <div
        ref={list}
        role="tablist"
        aria-label="Browser tabs"
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-none [scrollbar-width:none]"
        onWheel={({ deltaY, currentTarget }) => {
          currentTarget.scrollLeft += deltaY;
        }}
        onKeyDown={({ key }) => {
          if (key === 'ArrowRight') move(1);
          else if (key === 'ArrowLeft') move(-1);
        }}
      >
        {tabs.map((tab) => {
          const name = nameOf(tab);
          const selected = tab.id === active;
          const Icon = tab.agent ? Bot : Globe;
          return (
            <div
              key={tab.id}
              className={`group flex h-7 max-w-40 min-w-24 shrink-0 items-center rounded-full transition-colors ${selected ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover hover:text-ink'}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={[name, tab.url, tab.agent ? `${agentName} works in this tab` : '']
                  .filter(Boolean)
                  .join('\n')}
                onClick={() => onSelect(tab.id)}
                onAuxClick={({ button }) => {
                  if (button === 1) onClose(tab.id);
                }}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-full pl-2.5 text-xs outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                {tab.loading ? (
                  <LoaderCircle
                    size={13}
                    aria-label="Loading"
                    className="shrink-0 animate-spin motion-reduce:animate-none"
                  />
                ) : (
                  <Icon size={13} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                )}
                <span className="truncate">{name}</span>
              </button>
              <button
                type="button"
                aria-label={`Close ${name}`}
                onClick={() => onClose(tab.id)}
                className={`mr-1 grid size-5 shrink-0 place-items-center rounded-full text-muted transition hover:bg-glass-press hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent group-hover:opacity-100 ${selected ? '' : 'opacity-0'}`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <ToolbarButton icon={Plus} label="New tab" shortcut={mac ? '⌘T' : 'Ctrl+T'} onClick={onNew} />
    </div>
  );
}
