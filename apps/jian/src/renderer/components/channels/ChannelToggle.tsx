import { useId } from 'react';
import { Switch } from '../ui/Switch';

export function ChannelToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p id={id} className="font-medium">
          {label}
        </p>
        <p id={`${id}-description`} className="text-sm text-muted">
          {description}
        </p>
      </div>
      <Switch
        labelledBy={id}
        describedBy={`${id}-description`}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}
