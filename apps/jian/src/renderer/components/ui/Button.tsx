import type { ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'field' | 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variants: Record<ButtonVariant, string> = {
  primary: 'border border-transparent bg-accent text-on-accent hover:opacity-80 active:opacity-70',
  ghost: 'bg-transparent text-ink hover:bg-glass-hover active:bg-glass-press',
  outline:
    'border border-glass-edge bg-transparent text-ink hover:bg-glass-hover active:bg-glass-press',
  danger: 'border border-bad/45 bg-bad/5 text-bad-ink hover:bg-bad/10 active:bg-bad/15',
};

const sizes: Record<ButtonSize, string> = {
  field: 'h-8 gap-1.5 rounded-control px-3 text-sm',
  sm: 'h-7 gap-1.5 rounded-control px-2.5 text-sm',
  md: 'min-h-9 gap-2 rounded-control px-3.5 text-sm',
};

export function Button({
  variant = 'outline',
  size = 'md',
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={`inline-flex shrink-0 items-center justify-center font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 ${variants[variant]} ${sizes[size]} ${className}`.trim()}
    />
  );
}
