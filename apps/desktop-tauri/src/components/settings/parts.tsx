import { ChevronRight } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { Button } from '../Button';

/** Settings that belong together. */
export function Group({
  icon,
  title,
  note,
  children,
}: {
  icon?: ReactNode;
  title: string;
  note?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 grid-cols-1 gap-3">
      <div className="grid gap-0.5">
        <h2 id={id} className="flex items-center gap-2 text-sm font-medium">
          {icon}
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
    <div className="group/row flex min-h-15 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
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

/** Things of one kind, one under the other. */
export const Rows = ({ label, children }: { label: string; children: ReactNode }) => (
  <section
    aria-label={label}
    className="grid min-w-0 grid-cols-1 divide-y divide-glass-edge overflow-hidden rounded-3xl border border-glass-edge bg-surface"
  >
    {children}
  </section>
);

/** The name of a row, which opens what the row is about. */
export const RowTitle = ({ onOpen, children }: { onOpen: () => void; children: ReactNode }) => (
  <button
    type="button"
    onClick={onOpen}
    className="rounded-sm text-left wrap-anywhere underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
  >
    {children}
  </button>
);

/** A row that leads to a page of its own. */
export function RowLink({ title, note, onGo }: { title: string; note: string; onGo: () => void }) {
  return (
    <button
      type="button"
      onClick={onGo}
      className="flex min-h-15 min-w-0 items-center gap-4 px-5 py-3 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <span className="grid min-w-0 flex-1 grid-cols-1">
        <span className="text-sm">{title}</span>
        <span className="text-[13px] leading-relaxed text-muted">{note}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
    </button>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="py-16 text-center text-sm text-muted">{children}</p>
);

/** Why there is nothing to see, and another try. */
export const Trouble = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <div role="alert" className="grid justify-items-center gap-3 py-16">
    <p className="text-sm text-bad">{error}</p>
    <Button type="button" size="sm" onClick={onRetry}>
      Try again
    </Button>
  </div>
);
