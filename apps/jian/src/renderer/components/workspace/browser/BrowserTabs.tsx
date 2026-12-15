import { ScrollStrip } from '@jian/ui/scroll-strip';
import { Globe, Plus, X } from 'lucide-react';
import type { Ref } from 'react';
import type { BrowserTab } from '../../../../shared/browser';
import { ToolbarButton } from '../../ui/ToolbarButton';

export function BrowserTabs({
  ref,
  tabs,
  activeId,
  onNew,
  onSelect,
  onClose,
}: {
  ref?: Ref<HTMLDivElement>;
  tabs: BrowserTab[];
  activeId?: string;
  onNew: () => void;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
}) {
  return (
    <div ref={ref} className="flex h-full min-w-0 items-center gap-1 [app-region:no-drag]">
      <ScrollStrip
        role="group"
        aria-label="Browser tabs"
        active={activeId}
        className="flex min-w-0 flex-nowrap items-center gap-1"
      >
        {tabs.map(({ id, title, url }) => (
          <div
            key={id}
            className={`flex w-36 shrink-0 items-center rounded-control px-1 ${activeId === id ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover'}`}
          >
            <button
              type="button"
              title={title || url || 'New tab'}
              aria-current={activeId === id ? 'true' : undefined}
              className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control px-1.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              onClick={() => onSelect(id)}
            >
              <Globe aria-hidden="true" size={13} className="shrink-0" />
              <span className="truncate">{title || url || 'New tab'}</span>
            </button>
            <ToolbarButton
              icon={X}
              compact
              label={`Close tab: ${title || url || 'New tab'}`}
              onClick={() => onClose(id)}
            />
          </div>
        ))}
      </ScrollStrip>
      <ToolbarButton icon={Plus} label="New browser tab" onClick={onNew} />
    </div>
  );
}
