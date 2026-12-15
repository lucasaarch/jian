import { Menu } from '@base-ui/react/menu';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { popupOption, popupSurface, popupTrigger } from '../ui/popup';

export function ComposerChoice<T extends string>({
  label,
  value,
  choices,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  choices: readonly { value: T; label: string; icon?: ReactNode }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const selected = choices.find((choice) => choice.value === value);
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`${label}: ${selected?.label}`}
        className={`${popupTrigger} shrink-0`}
        disabled={disabled}
      >
        {selected?.icon}
        {selected?.label}
        <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Menu.Popup aria-label={label} className={`${popupSurface} w-max min-w-36 p-1.5`}>
            <Menu.RadioGroup
              value={value}
              onValueChange={(next) => {
                const choice = choices.find(({ value }) => value === next);
                if (choice) onChange(choice.value);
              }}
            >
              {choices.map(({ value, label, icon }) => (
                <Menu.RadioItem key={value} value={value} closeOnClick className={popupOption}>
                  {icon}
                  <span className="min-w-0 flex-1">{label}</span>
                  <Menu.RadioItemIndicator>
                    <Check size={14} aria-hidden="true" />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
