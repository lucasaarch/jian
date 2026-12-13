import { Menu } from '@base-ui/react/menu';
import { ChevronDown, Download, Plus, Server } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useRef } from 'react';
import { Button } from '../ui/Button';
import { popupOption, popupSurface } from '../ui/popup';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';

export type PluginSection = 'official' | 'marketplace' | 'mcp';

const tabs = [
  { id: 'official', label: 'Jian' },
  { id: 'marketplace', label: 'Personal' },
  { id: 'mcp', label: 'MCP' },
] as const;

export const pluginIntro = 'Manage connected plugins and workspace MCP servers.';

export type PluginToolbar = (props: {
  query: string;
  onQueryChange: (value: string) => void;
  categories?: readonly string[];
  category?: string;
  onCategoryChange?: (value: string) => void;
}) => ReactNode;

export function PluginCatalogToolbar({
  section,
  onSectionChange,
  onActiveTabMount,
  query,
  onQueryChange,
  categories = [],
  category = '',
  onCategoryChange,
  onAddMarketplace,
  onAddMcp,
  onImport,
}: Parameters<PluginToolbar>[0] & {
  section: PluginSection;
  onSectionChange: (section: PluginSection, keyboard?: boolean) => void;
  onActiveTabMount: (button: HTMLButtonElement) => void;
  onAddMarketplace: () => void;
  onAddMcp?: () => void;
  onImport?: () => void;
}) {
  const id = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    const target = tabs[next];
    if (!target) return;
    event.preventDefault();
    if (target.id === section) {
      tabRefs.current[next]?.focus();
      return;
    }
    onSectionChange(target.id, true);
  }

  return (
    <div className="grid w-full min-w-0 gap-5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-36 flex-1">
          <SearchField label="Search plugins" value={query} onChange={onQueryChange} />
        </div>
        <div className="w-40 shrink-0">
          <Select
            label="Filter by category"
            look="field"
            compact
            value={category}
            options={[
              { value: '', label: 'All categories' },
              ...categories.map((value) => ({ value, label: value })),
            ]}
            onChange={onCategoryChange ?? (() => {})}
            disabled={!categories.length}
          />
        </div>
        <Menu.Root>
          <Menu.Trigger render={<Button type="button" size="field" variant="primary" />}>
            <Plus size={14} aria-hidden="true" />
            New Plugin
            <ChevronDown size={13} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner className="z-50" align="end" sideOffset={6}>
              <Menu.Popup className={`${popupSurface} min-w-44 p-1`}>
                <Menu.Item className={popupOption} onClick={onAddMarketplace}>
                  <Plus size={14} aria-hidden="true" /> Add marketplace
                </Menu.Item>
                {onAddMcp ? (
                  <Menu.Item className={popupOption} onClick={onAddMcp}>
                    <Server size={14} aria-hidden="true" /> Add MCP server
                  </Menu.Item>
                ) : null}
                {onImport ? (
                  <Menu.Item className={popupOption} onClick={onImport}>
                    <Download size={14} aria-hidden="true" /> Import
                  </Menu.Item>
                ) : null}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <div
        role="tablist"
        aria-label="Plugin catalog"
        className="inline-flex h-8 w-fit max-w-full items-center gap-0.5 rounded-control border border-glass-edge bg-glass-hover p-0.5"
      >
        {tabs.map(({ id: key, label }, index) => (
          <button
            key={key}
            ref={(node) => {
              tabRefs.current[index] = node;
              if (node && section === key) onActiveTabMount(node);
            }}
            id={`${id}-${key}`}
            type="button"
            role="tab"
            aria-selected={section === key}
            tabIndex={section === key ? 0 : -1}
            onClick={() => onSectionChange(key)}
            onKeyDown={(event) => navigate(event, index)}
            className={`inline-flex h-full items-center whitespace-nowrap rounded-sm px-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent ${section === key ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
