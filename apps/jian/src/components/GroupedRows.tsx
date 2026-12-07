import type { ComponentPropsWithoutRef, ElementType, ReactNode } from 'react';

type GroupedRowsProps<T extends ElementType> = {
  as?: T;
  children: ReactNode;
  className?: string;
} & Omit<ComponentPropsWithoutRef<T>, 'as' | 'children' | 'className'>;

/** A rounded, bordered container for related rows. */
export function GroupedRows<T extends ElementType = 'div'>({
  as,
  children,
  className = '',
  ...props
}: GroupedRowsProps<T>) {
  const Component = as ?? 'div';
  return (
    <Component
      className={`grid min-w-0 grid-cols-1 divide-y divide-glass-edge overflow-hidden rounded-3xl border border-glass-edge bg-surface ${className}`.trim()}
      {...props}
    >
      {children}
    </Component>
  );
}

type GroupedRowProps<T extends ElementType> = {
  as?: T;
  children: ReactNode;
  className?: string;
  interactive?: boolean;
} & Omit<ComponentPropsWithoutRef<T>, 'as' | 'children' | 'className'>;

/** Shared spacing for one row inside a GroupedRows container. */
export function GroupedRow<T extends ElementType = 'div'>({
  as,
  children,
  className = '',
  interactive = false,
  ...props
}: GroupedRowProps<T>) {
  const Component = as ?? 'div';
  return (
    <Component
      className={`flex min-h-15 min-w-0 items-center gap-4 px-5 py-3 ${interactive ? 'text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent' : ''} ${className}`.trim()}
      {...props}
    >
      {children}
    </Component>
  );
}
