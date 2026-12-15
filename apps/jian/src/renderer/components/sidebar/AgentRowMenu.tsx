import { Menu } from '@base-ui/react/menu';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Brain,
  CalendarClock,
  ContactRound,
  MessagesSquare,
  Palette,
  Pencil,
  Pin,
  PinOff,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { RequestAgentAction } from '../../hooks/agents/useAgentActions';
import type { AgentOrderAction } from '../../hooks/agents/useAgentOrder';
import { RowContextMenu, rowMenuItem } from '../ui/RowContextMenu';

const sections = [
  {
    label: 'Agent settings',
    items: [
      { action: 'edit', label: 'Edit...', icon: Pencil },
      { action: 'defaults', label: 'Agent defaults', icon: SlidersHorizontal },
      { action: 'customize', label: 'Customize', icon: Palette },
    ],
  },
  {
    label: 'Agent tools',
    items: [
      { action: 'memories', label: 'Memories', icon: Brain },
      { action: 'skills', label: 'Skills', icon: BookOpen },
      { action: 'schedules', label: 'Schedules', icon: CalendarClock },
    ],
  },
  {
    label: 'Communication',
    items: [
      { action: 'channels', label: 'Channels', icon: MessagesSquare },
      { action: 'contacts', label: 'Contacts', icon: ContactRound },
    ],
  },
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
  onAction: (action: Parameters<RequestAgentAction>[1]) => void;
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
    <RowContextMenu
      label={`Actions for ${name}`}
      tooltip="Agent actions"
      selected={selected}
      className="group/agent relative"
      items={
        <>
          {sections.map((section) => (
            <Fragment key={section.label}>
              <Menu.Group aria-label={section.label}>
                {section.items.map(({ action, label, icon: Icon }) => (
                  <Menu.Item key={action} className={rowMenuItem} onClick={() => onAction(action)}>
                    <Icon size={15} aria-hidden="true" />
                    {label}
                  </Menu.Item>
                ))}
              </Menu.Group>
              <Menu.Separator className="my-1 border-t border-glass-edge" />
            </Fragment>
          ))}
          <Menu.Group aria-label="Sidebar order">
            {orderItems
              .filter(({ action }) => action === 'pin' || order.canMoveUp || order.canMoveDown)
              .map(({ action, label, icon: Icon, disabled }) => (
                <Menu.Item
                  key={action}
                  className={rowMenuItem}
                  disabled={disabled}
                  onClick={() => order.move(action)}
                >
                  <Icon size={15} aria-hidden="true" />
                  {label}
                </Menu.Item>
              ))}
          </Menu.Group>
          <Menu.Separator className="my-1 border-t border-glass-edge" />
          <Menu.Item className={`${rowMenuItem} text-bad-ink`} onClick={() => onAction('delete')}>
            <Trash2 size={15} aria-hidden="true" />
            Delete agent
          </Menu.Item>
        </>
      }
    >
      {children}
    </RowContextMenu>
  );
}
