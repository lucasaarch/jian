import { Switch as BaseSwitch } from '@base-ui/react/switch';

export function Switch({
  labelledBy,
  describedBy,
  checked,
  disabled,
  onChange,
}: {
  labelledBy: string;
  describedBy: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <BaseSwitch.Root
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      className="inline-flex h-5 w-8 shrink-0 items-center rounded-full bg-ink/20 p-0.5 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent data-checked:bg-ink data-disabled:opacity-50 motion-reduce:transition-none"
    >
      <BaseSwitch.Thumb className="block size-4 rounded-full bg-ink transition-transform data-checked:translate-x-3 data-checked:bg-canvas motion-reduce:transition-none" />
    </BaseSwitch.Root>
  );
}
