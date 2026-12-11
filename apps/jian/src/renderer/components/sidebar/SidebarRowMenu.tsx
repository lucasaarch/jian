import { Menu } from '@base-ui/react/menu';
import { EllipsisVertical } from 'lucide-react';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';
import { ToolbarButton } from '../ui/ToolbarButton';

export const sidebarMenuItem =
  'flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 outline-none select-none data-highlighted:bg-glass-press data-disabled:cursor-default data-disabled:opacity-45';

export function SidebarRowMenu({
  label,
  tooltip,
  selected,
  compact = false,
  className,
  items,
  children,
}: {
  label: string;
  tooltip: string;
  selected: boolean;
  compact?: boolean;
  className: string;
  items: ReactNode;
  children: (trigger: ReactNode) => ReactNode;
}) {
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Menu.Positioner.Props['anchor']>();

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
        className={className}
        onContextMenu={openAtPointer}
      >
        {children(
          <Menu.Trigger
            id={triggerId}
            render={
              <ToolbarButton
                icon={EllipsisVertical}
                label={label}
                tooltip={tooltip}
                compact={compact}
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
            {items}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
