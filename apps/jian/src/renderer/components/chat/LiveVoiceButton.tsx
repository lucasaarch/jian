import { Menu } from '@base-ui/react/menu';
import { Phone } from 'lucide-react';
import { popupSurface } from '../ui/popup';
import { rowMenuItem } from '../ui/RowContextMenu';
import { ToolbarButton } from '../ui/ToolbarButton';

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

  if (active || blocked || off || onStartDefault) {
    return (
      <ToolbarButton
        icon={Phone}
        iconTone={active ? 'good' : undefined}
        label={label}
        tooltip={off && !active && !blocked ? 'Live calls are off in Defaults' : undefined}
        disabled={!active && (blocked || off || disabled)}
        onClick={active ? onShowControls : onStartDefault}
      />
    );
  }

  return (
    <Menu.Root>
      <Menu.Trigger disabled={disabled} render={<ToolbarButton icon={Phone} label={label} />} />
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
          <Menu.Popup aria-label="Live voice providers" className={`${popupSurface} min-w-52 p-1`}>
            {accounts.map(({ id, label, detail, start }) => (
              <Menu.Item key={id} className={rowMenuItem} onClick={start}>
                <span>{label}</span>
                <span className="ml-auto max-w-32 truncate text-xs text-muted">{detail}</span>
              </Menu.Item>
            ))}
            {!accounts.length ? (
              <Menu.Item className={rowMenuItem} disabled>
                {unavailableText}
              </Menu.Item>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
