import type { ReactNode } from 'react';

/** A catalog section fits two columns when the content area has room for them. */
export function CatalogRows({
  label,
  children,
  headingLevel = 'h2',
}: {
  label: string;
  children: ReactNode;
  headingLevel?: 'h2' | 'h3';
}) {
  const Heading = headingLevel;
  return (
    <section aria-label={label} className="grid grid-cols-1 gap-1">
      <Heading className="text-sm font-medium">{label}</Heading>
      <div className="@container">
        <ul className="grid grid-cols-2 gap-x-10 @max-[44rem]:grid-cols-1">{children}</ul>
      </div>
    </section>
  );
}

export function CatalogRow({
  icon,
  name,
  badge,
  description,
  byline,
  controls,
  openLabel,
  onOpen,
}: {
  icon: ReactNode;
  name: string;
  badge?: ReactNode;
  description: string;
  byline: ReactNode;
  controls?: ReactNode;
  openLabel?: string;
  onOpen: () => void;
}) {
  return (
    <li className="group relative min-w-0">
      <button
        type="button"
        aria-label={openLabel}
        onClick={onOpen}
        className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-start gap-3 rounded-lg px-2 pt-3 text-left transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover focus-visible:outline-none"
      >
        <span className="mt-0.5 flex">{icon}</span>
        <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5 border-b border-glass-edge pb-3 group-last:border-transparent @min-[44rem]:group-[:nth-last-child(2):nth-child(odd)]:border-transparent">
          <span className={`flex min-w-0 items-center gap-1.5 ${controls ? 'pr-20' : ''}`}>
            <span className="min-w-0 truncate text-[13px] font-medium">{name}</span>
            {badge}
          </span>
          <span className={`truncate text-xs text-muted ${controls ? 'pr-20' : ''}`}>
            {description}
          </span>
          <span className="truncate text-xs text-muted/70">{byline}</span>
        </span>
      </button>
      {controls ? (
        <div className="absolute top-3 right-0 flex h-8 items-center gap-1">{controls}</div>
      ) : null}
    </li>
  );
}

export function CatalogSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="grid gap-8">
      <span className="sr-only">{label}…</span>
      <div aria-hidden="true" className="grid gap-3 motion-safe:animate-pulse">
        <div className="h-4 w-24 rounded bg-glass-press" />
        <div className="@container">
          <div className="grid grid-cols-2 gap-x-10 @max-[44rem]:grid-cols-1">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="grid gap-2 border-b border-glass-edge py-3">
                <div className="h-3 w-1/3 rounded bg-glass-press" />
                <div className="h-3 w-4/5 rounded bg-glass-press" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
