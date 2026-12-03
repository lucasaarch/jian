import { Switch as BaseSwitch } from '@base-ui/react/switch';

/** On or off, beside what it is about. */
export function Switch({
  label,
  describedBy,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  describedBy?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <BaseSwitch.Root
      aria-label={label}
      aria-describedby={describedBy}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onChange(next)}
      className="group flex h-6.5 w-11 shrink-0 cursor-default items-center rounded-full bg-glass-press p-0.75 outline-none transition-colors duration-250 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent data-checked:bg-accent data-disabled:opacity-45 motion-reduce:transition-none"
    >
      {/* It stretches under the press and travels on release. */}
      <BaseSwitch.Thumb className="h-5 w-5 rounded-full bg-ink/85 shadow-sm transition-[translate,width,background-color] duration-300 ease-[cubic-bezier(0.34,1.3,0.64,1)] group-active:w-6 data-checked:translate-x-4.5 data-checked:bg-canvas group-active:data-checked:translate-x-3.5 motion-reduce:transition-none" />
    </BaseSwitch.Root>
  );
}
