import type { ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variants: Record<ButtonVariant, string> = {
  primary: 'border border-transparent bg-accent text-canvas hover:opacity-80 active:opacity-70',
  ghost: 'bg-transparent text-ink hover:bg-glass-hover active:bg-glass-press',
  outline:
    'border border-glass-edge bg-glass-hover text-ink hover:bg-glass-press active:bg-glass-press',
  danger: 'border border-bad/45 bg-bad/5 text-bad-ink hover:bg-bad/10 active:bg-bad/15',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-9 gap-1.5 px-3 text-xs',
  md: 'min-h-10 gap-2 px-4 text-sm',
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
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 ${variants[variant]} ${sizes[size]} ${className}`.trim()}
    />
  );
}
