import { Menu } from '@base-ui/react/menu';
import { Ellipsis, type LucideIcon } from 'lucide-react';
import { Fragment } from 'react';
import { popupOption, popupSurface } from './popup';
import { Tooltip } from './Tooltip';

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  /** It takes something away. */
  danger?: boolean;
  disabled?: boolean;
  /** What it begins is apart from what is before it. */
  divided?: boolean;
  onSelect: () => void;
}

/** What may be done to one thing, behind three dots beside it. */
export function ActionMenu({
  label,
  actions,
  icon: Sign = Ellipsis,
  disabled,
  small = false,
  tooltip = false,
}: {
  label: string;
  actions: MenuAction[];
  /** What it is for, where that is not everything else. */
  icon?: LucideIcon;
  disabled?: boolean;
  /** As big as the buttons of a toolbar, where it stands among them. */
  small?: boolean;
  /** Names it in the app's tooltip, where a button with only a sign stands on its own. */
  tooltip?: boolean;
}) {
  const trigger = (
    <Menu.Trigger
      aria-label={label}
      title={tooltip ? undefined : label}
      disabled={disabled}
      className={`grid ${small ? 'size-7' : 'size-8'} shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press data-popup-open:text-ink data-disabled:opacity-45`}
    >
      <Sign size={16} strokeWidth={Sign === Ellipsis ? 2 : 1.5} aria-hidden="true" />
    </Menu.Trigger>
  );
  return (
    <Menu.Root>
      {tooltip ? <Tooltip label={label}>{trigger}</Tooltip> : trigger}
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
          <Menu.Popup className={`${popupSurface} min-w-44 p-1.5`}>
            {actions.map(
              ({ label: name, icon: Icon, danger, disabled: off, divided, onSelect }) => (
                <Fragment key={name}>
                  {divided ? <Menu.Separator className="mx-2 my-1.5 h-px bg-glass-edge" /> : null}
                  <Menu.Item
                    disabled={off}
                    onClick={onSelect}
                    className={`${popupOption} data-disabled:opacity-45 ${danger ? 'text-bad' : ''}`}
                  >
                    <Icon size={15} aria-hidden="true" className={danger ? '' : 'text-muted'} />
                    {name}
                  </Menu.Item>
                </Fragment>
              ),
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
