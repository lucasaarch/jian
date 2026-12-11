import { Menu } from '@base-ui/react/menu';
import {
  ArrowDown,
  ArrowUp,
  EllipsisVertical,
  Palette,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';
import type { AgentAction } from '../../hooks/agents/useAgentActions';
import type { AgentOrderAction } from '../../hooks/agents/useAgentOrder';
import { ToolbarButton } from '../ui/ToolbarButton';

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

const itemClass =
  'flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 outline-none select-none data-highlighted:bg-glass-press data-disabled:cursor-default data-disabled:opacity-45';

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
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Menu.Positioner.Props['anchor']>();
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

  function openAtPointer(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY } = event;
    setAnchor({ getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) });
    setOpen(true);
  }

  return (
    <Menu.Root
      triggerId={triggerId}
      open={open}
      onOpenChange={(next) => {
        if (next) setAnchor(undefined);
        setOpen(next);
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: The same menu has a focusable button for keyboard access. */}
      <div
        data-selected={selected || undefined}
        data-menu-open={open || undefined}
        className="group/agent relative rounded-xl transition-colors hover:bg-glass-hover data-selected:bg-glass-press"
        onContextMenu={openAtPointer}
      >
        {children(
          <Menu.Trigger
            id={triggerId}
            render={
              <ToolbarButton
                icon={EllipsisVertical}
                label={`Actions for ${name}`}
                tooltip="Agent actions"
              />
            }
          />,
        )}
      </div>
      <Menu.Portal>
        <Menu.Positioner
          anchor={anchor}
          align={anchor ? 'start' : 'end'}
          sideOffset={anchor ? 2 : 6}
          className="z-50"
        >
          <Menu.Popup className="min-w-44 origin-(--transform-origin) rounded-xl border border-glass-edge bg-surface p-1 text-[13px] shadow-glass outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0 motion-reduce:duration-0">
            <Menu.Group>
              {items.map(({ action, label, icon: Icon }) => (
                <Menu.Item key={action} className={itemClass} onClick={() => onAction(action)}>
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
                  className={itemClass}
                  disabled={disabled}
                  onClick={() => order.move(action)}
                >
                  <Icon size={15} aria-hidden="true" />
                  {label}
                </Menu.Item>
              ))}
            </Menu.Group>
            <Menu.Separator className="my-1 border-t border-glass-edge" />
            <Menu.Item className={`${itemClass} text-bad-ink`} onClick={() => onAction('delete')}>
              <Trash2 size={15} aria-hidden="true" />
              Delete agent
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
