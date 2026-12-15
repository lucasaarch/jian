import { Menu } from '@base-ui/react/menu';
import { EllipsisVertical } from 'lucide-react';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';
import { popupOption, popupSurface } from './popup';
import { ToolbarButton } from './ToolbarButton';

export const rowMenuItem = `${popupOption} cursor-pointer data-disabled:cursor-default data-disabled:opacity-45`;

export function RowContextMenu({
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
  selected?: boolean;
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
          collisionAvoidance={{ fallbackAxisSide: 'end' }}
          className="z-50"
        >
          <Menu.Popup
            className={`${popupSurface} max-h-[var(--available-height)] min-w-44 overflow-y-auto overscroll-contain p-1`}
          >
            {items}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
