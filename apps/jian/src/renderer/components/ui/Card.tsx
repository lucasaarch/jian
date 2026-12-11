import type { HTMLAttributes } from 'react';

export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'article' | 'div' | 'section';
  padding?: CardPadding;
}

const paddingClasses: Record<CardPadding, string> = {
  none: 'p-0',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-6',
};

export function Card({ as: Element = 'div', padding = 'md', className = '', ...props }: CardProps) {
  return (
    <Element
      {...props}
      className={`min-w-0 rounded-panel border border-glass-edge bg-panel ${paddingClasses[padding]} ${className}`.trim()}
    />
  );
}
