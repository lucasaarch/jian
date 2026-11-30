import { Menu } from '@base-ui/react/menu';
import { Ellipsis, type LucideIcon } from 'lucide-react';
import { popupOption, popupSurface } from './popup';

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  /** It takes something away. */
  danger?: boolean;
  onSelect: () => void;
}

/** What may be done to one thing, behind three dots beside it. */
export function ActionMenu({
  label,
  actions,
  icon: Sign = Ellipsis,
  disabled,
}: {
  label: string;
  actions: MenuAction[];
  /** What it is for, where that is not everything else. */
  icon?: LucideIcon;
  disabled?: boolean;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={label}
        title={label}
        disabled={disabled}
        className="grid size-8 shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press data-popup-open:text-ink data-disabled:opacity-45"
      >
        <Sign size={16} strokeWidth={Sign === Ellipsis ? 2 : 1.5} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
          <Menu.Popup className={`${popupSurface} min-w-44 p-1.5`}>
            {actions.map(({ label: name, icon: Icon, danger, onSelect }) => (
              <Menu.Item
                key={name}
                onClick={onSelect}
                className={`${popupOption} ${danger ? 'text-bad' : ''}`}
              >
                <Icon size={15} aria-hidden="true" className={danger ? '' : 'text-muted'} />
                {name}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
