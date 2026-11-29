import { type InputHTMLAttributes, type ReactNode, useId } from 'react';

const inputClassName =
  'h-10 w-full rounded-xl border border-glass-edge bg-glass-hover px-3.5 text-sm text-ink outline-none transition-[border-color,background-color,box-shadow] placeholder:text-muted/70 hover:bg-glass-press focus:border-ink/25 focus:bg-glass-press focus:shadow-[0_0_0_3px] focus:shadow-ink/8 disabled:cursor-not-allowed disabled:opacity-50';

export interface InputFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
}

export function InputField({ label, hint, error, className = '', ...props }: InputFieldProps) {
  const id = useId();
  const descriptionId = hint || error ? `${id}-description` : undefined;
  const describedBy =
    [props['aria-describedby'], descriptionId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink">
        {label}
      </label>
      <input
        {...props}
        id={id}
        aria-describedby={describedBy}
        aria-invalid={error ? true : props['aria-invalid']}
        className={`${inputClassName} ${className}`.trim()}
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
