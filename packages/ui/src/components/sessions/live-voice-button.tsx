'use client';

import { Menu } from '@base-ui/react/menu';
import { Phone } from 'lucide-react';
import { iconButton } from '../../kit/icon-button';
import { MenuEntry, menuPopup } from '../../kit/menu';

export function LiveVoiceButton({
  active,
  blocked = false,
  off = false,
  disabled,
  accounts,
  unavailableText,
  onStartDefault,
  onShowControls,
}: {
  active: boolean;
  blocked?: boolean;
  off?: boolean;
  disabled: boolean;
  accounts: readonly { id: string; label: string; detail: string; start(): void }[];
  unavailableText: string;
  onStartDefault?: () => void;
  onShowControls: () => void;
}) {
  const label = active
    ? 'Show live call controls'
    : blocked
      ? 'Another live call is active'
      : off
        ? 'Live calls are off'
        : 'Start live voice';
  const icon = <Phone size={16} className={active ? 'text-good' : undefined} aria-hidden="true" />;

  if (active || blocked || off || onStartDefault) {
    return (
      <button
        type="button"
        className={iconButton}
        aria-label={label}
        title={off && !active && !blocked ? 'Live calls are off in Defaults' : label}
        disabled={!active && (blocked || off || disabled)}
        onClick={active ? onShowControls : onStartDefault}
      >
        {icon}
      </button>
    );
  }

  return (
    <Menu.Root>
      <Menu.Trigger className={iconButton} aria-label={label} title={label} disabled={disabled}>
        {icon}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
          <Menu.Popup
            aria-label="Live voice providers"
            className={`${menuPopup} min-w-52 bg-floating shadow-glass`}
          >
            {accounts.map(({ id, label, detail, start }) => (
              <MenuEntry key={id} onClick={start}>
                <span>{label}</span>
                <span className="ml-auto max-w-32 truncate text-xs text-muted">{detail}</span>
              </MenuEntry>
            ))}
            {!accounts.length ? (
              <MenuEntry disabled onClick={onShowControls}>
                {unavailableText}
              </MenuEntry>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
