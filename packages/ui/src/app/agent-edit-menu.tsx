'use client';

import { ContextMenu } from '@base-ui/react/context-menu';
import {
  AlarmClock,
  Brain,
  ContactRound,
  GraduationCap,
  MessagesSquare,
  Pencil,
  RotateCcw,
  ScrollText,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Fragment, type ReactElement, useState } from 'react';
import { MenuDivider, MenuEntry, MenuGroup, PopupSearch, searchableMenuPopup } from '../kit';
import type { AgentItemPage } from '../lib/navigation';
import { matchesQuery } from '../lib/search';
import type { AgentMaintenance } from '../lib/stores/agent-overlay';

type AgentActions = {
  onEdit: () => void;
  onPage: (page: AgentItemPage) => void;
  onMaintenance: (kind: AgentMaintenance) => void;
  disabled?: boolean;
};

export function AgentActionEntries({
  onEdit,
  onMaintenance,
  onPage,
  disabled = false,
}: AgentActions) {
  const [query, setQuery] = useState('');
  const groups = [
    {
      id: 'settings',
      label: '',
      items: [
        { name: 'Edit', icon: Pencil, run: onEdit },
        { name: 'Defaults', icon: SlidersHorizontal, run: () => onPage('defaults') },
      ],
    },
    {
      id: 'automation',
      label: 'Automation',
      items: [{ name: 'Schedules', icon: AlarmClock, run: () => onPage('schedules') }],
    },
    {
      id: 'knowledge',
      label: 'Knowledge',
      items: [
        { name: 'Skills', icon: ScrollText, run: () => onPage('skills') },
        { name: 'Memories', icon: Brain, run: () => onPage('memories') },
        { name: 'Learning', icon: GraduationCap, run: () => onPage('learning') },
      ],
    },
    {
      id: 'communication',
      label: 'Communication',
      items: [
        { name: 'Channels', icon: MessagesSquare, run: () => onPage('channels') },
        { name: 'Contacts', icon: ContactRound, run: () => onPage('contacts') },
      ],
    },
    {
      id: 'maintenance',
      label: '',
      items: [
        { name: 'Reset', icon: RotateCcw, run: () => onMaintenance('reset') },
        { name: 'Delete', icon: Trash2, run: () => onMaintenance('delete') },
      ],
    },
  ]
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => matchesQuery(`${group.label} ${item.name}`, query)),
    }))
    .filter((group) => group.items.length);
  return (
    <PopupSearch
      aria-label="Search agent actions"
      placeholder="Search actions"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => {
        // The menu's typeahead would otherwise move focus away after the first character.
        if (event.key === 'Escape' || event.key === 'Tab') return;
        event.stopPropagation();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const items = event.currentTarget
            .closest('[role="menu"]')
            ?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])');
          items?.[event.key === 'ArrowDown' ? 0 : items.length - 1]?.focus();
        }
      }}
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
        {groups.map(({ id, label, items }, index) => {
          const rows = items.map(({ name, icon: Icon, run }) => (
            <MenuEntry
              key={name}
              icon={<Icon size={14} />}
              onClick={run}
              disabled={disabled}
              danger={id === 'maintenance'}
            >
              {name}
            </MenuEntry>
          ));
          return (
            <Fragment key={id}>
              {index > 0 && <MenuDivider />}
              {label ? <MenuGroup label={label}>{rows}</MenuGroup> : rows}
            </Fragment>
          );
        })}
        {!groups.length && (
          <div role="status" className="px-2.5 py-2 text-muted">
            No matching actions.
          </div>
        )}
      </div>
    </PopupSearch>
  );
}

export function AgentEditMenu({ trigger, ...actions }: AgentActions & { trigger: ReactElement }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={trigger} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner side="right" align="start" sideOffset={4} className="z-50">
          <ContextMenu.Popup className={searchableMenuPopup}>
            <AgentActionEntries {...actions} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
