import { ChevronDown } from 'lucide-react';
import { type ReactNode, type SelectHTMLAttributes, useId } from 'react';

const selectClassName =
  'h-10 w-full appearance-none rounded-xl border border-glass-edge bg-glass-hover px-3.5 pr-9 text-sm text-ink outline-none transition-[border-color,background-color,box-shadow] hover:bg-glass-press focus:border-ink/25 focus:bg-glass-press focus:shadow-[0_0_0_3px] focus:shadow-ink/8 disabled:cursor-not-allowed disabled:opacity-50';

export interface SelectFieldProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}

export function SelectField({
  label,
  hint,
  error,
  children,
  className = '',
  ...props
}: SelectFieldProps) {
  const id = useId();
  const descriptionId = hint || error ? `${id}-description` : undefined;
  const describedBy =
    [props['aria-describedby'], descriptionId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink">
        {label}
      </label>
      <span className="relative block min-w-0">
        <select
          {...props}
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : props['aria-invalid']}
          className={`${selectClassName} ${className}`.trim()}
        >
          {children}
        </select>
        <ChevronDown
          size={15}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted"
        />
      </span>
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
