'use client';

import { ContextMenu } from '@base-ui/react/context-menu';
import { Brain, Pencil, RotateCcw, ScrollText, Trash2 } from 'lucide-react';
import type { ReactElement } from 'react';
import { MenuDivider, MenuEntry, menuPopup } from '../kit';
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
        icon={<ScrollText size={14} />}
        onClick={() => onPage('skills')}
        disabled={disabled}
      >
        Skills
      </MenuEntry>
      <MenuEntry icon={<Brain size={14} />} onClick={() => onPage('memories')} disabled={disabled}>
        Memories
      </MenuEntry>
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
        <ContextMenu.Positioner sideOffset={4} className="z-50">
          <ContextMenu.Popup className={menuPopup}>
            <AgentActionEntries {...actions} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
