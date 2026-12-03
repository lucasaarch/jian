import { type ButtonHTMLAttributes, createContext, useContext } from 'react';

export const ButtonFormContext = createContext<string | undefined>(undefined);

export type ButtonVariant = 'primary' | 'ghost' | 'outline';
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
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-9 gap-1.5 px-3 text-xs',
  md: 'min-h-10 gap-2 px-4 text-sm',
};

export function Button({
  form,
  variant = 'outline',
  size = 'md',
  className = '',
  ...props
}: ButtonProps) {
  const inheritedForm = useContext(ButtonFormContext);

  return (
    <button
      {...props}
      form={form ?? inheritedForm}
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 ${variants[variant]} ${sizes[size]} ${className}`.trim()}
    />
  );
}
