import { type ComponentPropsWithRef, type ReactNode, useId } from 'react';
import { fieldClassName, inputHeight } from './fieldStyle';

export interface InputFieldProps extends Omit<ComponentPropsWithRef<'input'>, 'size'> {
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
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <input
        {...props}
        id={id}
        aria-describedby={describedBy}
        aria-invalid={error ? true : props['aria-invalid']}
        className={`${inputHeight} ${fieldClassName} ${className}`.trim()}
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
