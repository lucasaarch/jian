import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import type { ReactNode } from 'react';

/** A compact, keyboard-accessible choice among a small set of visible options. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  flat = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode; count?: ReactNode }[];
  flat?: boolean;
  onChange: (value: T, event: { x: number; y: number }) => void;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      className={
        flat
          ? 'inline-flex w-fit gap-0.5'
          : 'inline-flex h-8 w-fit gap-0.5 rounded-control border border-glass-edge bg-glass-hover p-0.5'
      }
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          onClick={(event) => onChange(option.value, { x: event.clientX, y: event.clientY })}
          className={`inline-flex items-center gap-1.5 ${flat ? 'rounded-control' : 'rounded-sm'} px-2.5 whitespace-nowrap text-muted transition-colors hover:text-ink data-pressed:bg-glass-press data-pressed:text-ink ${flat ? 'h-7 text-sm' : 'h-full text-sm'}`}
        >
          {option.icon}
          {option.label}
          {option.count !== undefined ? <span className="text-muted">{option.count}</span> : null}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
