import { type ReactNode, useId } from 'react';
import { Select, type SelectOption } from './Select';

export interface SelectFieldProps {
  label: ReactNode;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
}

export function SelectField({ label, hint, error, ...select }: SelectFieldProps) {
  const id = useId();
  const descriptionId = hint || error ? `${id}-description` : undefined;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink">
        {label}
      </label>
      <Select
        {...select}
        id={id}
        look="field"
        describedBy={descriptionId}
        invalid={Boolean(error)}
      />
      {(hint || error) && (
        <small
          id={descriptionId}
          className={`text-xs leading-snug ${error ? 'text-bad' : 'text-muted'}`}
          role={error ? 'alert' : undefined}
        >
          {error ?? hint}
        </small>
      )}
    </div>
  );
}
