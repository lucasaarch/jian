import type { ReactNode } from 'react';
import { surfaceCard } from './page-layout';

/** A quiet, centered explanation for a list that has no items yet. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  surface = true,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  /** Whether the state sits on a card surface or directly on its parent. */
  surface?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={`${surface ? surfaceCard : ''} grid justify-items-center gap-3 px-6 py-8 text-center`}
    >
      {icon && (
        <span className="grid size-10 place-items-center rounded-lg bg-glass-press text-muted">
          {icon}
        </span>
      )}
      <div className="grid max-w-md gap-1">
        <h2 className="text-sm font-medium text-ink">{title}</h2>
        <p className="text-[13px] leading-relaxed text-muted">{description}</p>
      </div>
      {action}
    </section>
  );
}
