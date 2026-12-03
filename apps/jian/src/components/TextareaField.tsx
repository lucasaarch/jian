import { type ReactNode, type TextareaHTMLAttributes, useId } from 'react';
import { GrowingTextarea } from './GrowingTextarea';

export interface TextareaFieldProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: ReactNode;
  hint?: ReactNode;
}

/** A field for more than a line, as tall as what is in it, up to a point. */
export function TextareaField({ label, hint, className = '', ...props }: TextareaFieldProps) {
  const id = useId();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <GrowingTextarea
        {...props}
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={`max-h-96 min-h-28 w-full resize-none rounded-xl border border-glass-edge bg-glass-hover px-3.5 py-2.5 text-sm leading-relaxed font-normal outline-none transition-colors placeholder:text-muted/70 hover:bg-glass-press focus:border-ink/25 focus:bg-glass-press ${className}`.trim()}
      />
      {hint ? (
        <small id={`${id}-hint`} className="text-xs leading-snug text-muted">
          {hint}
        </small>
      ) : null}
    </div>
  );
}
