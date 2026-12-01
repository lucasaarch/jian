import { type ReactNode, useId } from 'react';

/** A part of what a popup tells, under its name. */
export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 grid-cols-1 gap-1">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 id={id} className="text-xs font-medium text-muted">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export const quiet =
  'rounded-full px-2.5 py-1 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45';

export const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="text-[13px] text-muted">{children}</p>
);
