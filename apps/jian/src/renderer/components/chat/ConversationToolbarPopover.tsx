import { Popover } from '@base-ui/react/popover';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { popupSurface } from '../ui/popup';
import { ToolbarButton } from '../ui/ToolbarButton';

export function ConversationToolbarPopover({
  title,
  label,
  icon,
  iconTone,
  caption,
  count,
  children,
}: {
  title: string;
  label: string;
  icon: LucideIcon;
  iconTone?: 'good' | 'bad';
  caption: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <ToolbarButton
            icon={icon}
            label={label}
            iconTone={iconTone}
            caption={
              <span aria-hidden="true">
                <span className="hidden whitespace-nowrap @min-[17rem]/conversation-toolbar:inline">
                  {caption}
                </span>
                {count ? (
                  <span className="absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full bg-accent px-0.5 text-center text-[9px] leading-3.5 text-on-accent @min-[17rem]/conversation-toolbar:hidden">
                    {count}
                  </span>
                ) : null}
              </span>
            }
          />
        }
      />
      <Popover.Portal>
        <Popover.Positioner align="start" sideOffset={6} className="z-60">
          <Popover.Popup
            className={`${popupSurface} grid max-h-[var(--available-height)] w-96 max-w-[var(--available-width)] gap-3 overflow-y-auto overscroll-contain p-3`}
          >
            <Popover.Title className="text-sm font-semibold">{title}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
