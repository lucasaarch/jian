import { type ReactNode, useId } from 'react';

/** Settings that belong together. */
export function Group({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 grid-cols-1 gap-3">
      <div className="grid gap-0.5">
        <h2 id={id} className="text-sm font-medium">
          {title}
        </h2>
        {note ? <p className="text-[13px] leading-relaxed text-muted">{note}</p> : null}
      </div>
      <div className="grid min-w-0 grid-cols-1 divide-y divide-glass-edge overflow-hidden rounded-3xl border border-glass-edge bg-surface">
        {children}
      </div>
    </section>
  );
}

/** One setting: what it is, and what changes it beside it. */
export function Row({
  icon,
  title,
  note,
  children,
}: {
  icon?: ReactNode;
  title: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-15 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
      {icon}
      <div className="grid min-w-40 flex-1 grid-cols-1">
        <p className="text-sm wrap-anywhere">{title}</p>
        {note ? (
          <div className="text-[13px] leading-relaxed text-muted wrap-anywhere">{note}</div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
