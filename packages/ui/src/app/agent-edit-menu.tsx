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
import type { ReactElement } from 'react';
import { MenuDivider, MenuEntry, MenuGroup, menuPopup } from '../kit';
import type { AgentItemPage } from '../lib/navigation';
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
  return (
    <>
      <MenuEntry icon={<Pencil size={14} />} onClick={onEdit} disabled={disabled}>
        Edit
      </MenuEntry>
      <MenuEntry
        icon={<SlidersHorizontal size={14} />}
        onClick={() => onPage('defaults')}
        disabled={disabled}
      >
        Defaults
      </MenuEntry>
      <MenuDivider />
      <MenuGroup label="Automation">
        <MenuEntry
          icon={<AlarmClock size={14} />}
          onClick={() => onPage('schedules')}
          disabled={disabled}
        >
          Schedules
        </MenuEntry>
      </MenuGroup>
      <MenuDivider />
      <MenuGroup label="Knowledge">
        <MenuEntry
          icon={<ScrollText size={14} />}
          onClick={() => onPage('skills')}
          disabled={disabled}
        >
          Skills
        </MenuEntry>
        <MenuEntry
          icon={<Brain size={14} />}
          onClick={() => onPage('memories')}
          disabled={disabled}
        >
          Memories
        </MenuEntry>
        <MenuEntry
          icon={<GraduationCap size={14} />}
          onClick={() => onPage('learning')}
          disabled={disabled}
        >
          Learning
        </MenuEntry>
      </MenuGroup>
      <MenuDivider />
      <MenuGroup label="Communication">
        <MenuEntry
          icon={<MessagesSquare size={14} />}
          onClick={() => onPage('channels')}
          disabled={disabled}
        >
          Channels
        </MenuEntry>
        <MenuEntry
          icon={<ContactRound size={14} />}
          onClick={() => onPage('contacts')}
          disabled={disabled}
        >
          Contacts
        </MenuEntry>
      </MenuGroup>
      <MenuDivider />
      <MenuEntry
        danger
        icon={<RotateCcw size={14} />}
        disabled={disabled}
        onClick={() => onMaintenance('reset')}
      >
        Reset
      </MenuEntry>
      <MenuEntry
        danger
        icon={<Trash2 size={14} />}
        disabled={disabled}
        onClick={() => onMaintenance('delete')}
      >
        Delete
      </MenuEntry>
    </>
  );
}

export function AgentEditMenu({ trigger, ...actions }: AgentActions & { trigger: ReactElement }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={trigger} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner side="right" align="start" sideOffset={4} className="z-50">
          <ContextMenu.Popup className={menuPopup}>
            <AgentActionEntries {...actions} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
