import { Menu } from '@base-ui/react/menu';
import { ArrowDown, ArrowUp, Palette, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AgentAction } from '../../hooks/agents/useAgentActions';
import type { AgentOrderAction } from '../../hooks/agents/useAgentOrder';
import { SidebarRowMenu, sidebarMenuItem } from './SidebarRowMenu';

const items = [
  { action: 'edit', label: 'Edit...', icon: Pencil },
  { action: 'customize', label: 'Customize', icon: Palette },
] as const;

export interface AgentMenuOrder {
  pinned: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  move: (action: AgentOrderAction) => void;
}

export function AgentRowMenu({
  name,
  selected,
  order,
  onAction,
  children,
}: {
  name: string;
  selected: boolean;
  order: AgentMenuOrder;
  onAction: (action: AgentAction) => void;
  children: (menuButton: ReactNode) => ReactNode;
}) {
  const orderItems = [
    {
      action: 'pin',
      label: order.pinned ? 'Unpin' : 'Pin to top',
      icon: order.pinned ? PinOff : Pin,
      disabled: false,
    },
    { action: 'up', label: 'Move up', icon: ArrowUp, disabled: !order.canMoveUp },
    { action: 'down', label: 'Move down', icon: ArrowDown, disabled: !order.canMoveDown },
  ] as const;

  return (
    <SidebarRowMenu
      label={`Actions for ${name}`}
      tooltip="Agent actions"
      selected={selected}
      className="group/agent relative"
      items={
        <>
          <Menu.Group>
            {items.map(({ action, label, icon: Icon }) => (
              <Menu.Item key={action} className={sidebarMenuItem} onClick={() => onAction(action)}>
                <Icon size={15} aria-hidden="true" />
                {label}
              </Menu.Item>
            ))}
          </Menu.Group>
          <Menu.Separator className="my-1 border-t border-glass-edge" />
          <Menu.Group>
            {orderItems.map(({ action, label, icon: Icon, disabled }) => (
              <Menu.Item
                key={action}
                className={sidebarMenuItem}
                disabled={disabled}
                onClick={() => order.move(action)}
              >
                <Icon size={15} aria-hidden="true" />
                {label}
              </Menu.Item>
            ))}
          </Menu.Group>
          <Menu.Separator className="my-1 border-t border-glass-edge" />
          <Menu.Item
            className={`${sidebarMenuItem} text-bad-ink`}
            onClick={() => onAction('delete')}
          >
            <Trash2 size={15} aria-hidden="true" />
            Delete agent
          </Menu.Item>
        </>
      }
    >
      {children}
    </SidebarRowMenu>
  );
}
