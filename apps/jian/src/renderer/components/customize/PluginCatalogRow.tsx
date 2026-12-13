import type { ReactNode } from 'react';

/** The Core Rust catalog row, using this renderer's glass tokens. */
export function PluginCatalogRow({
  icon,
  name,
  badge,
  description,
  byline,
  disabled,
  onOpen,
}: {
  icon: ReactNode;
  name: string;
  badge?: ReactNode;
  description: string;
  byline: string;
  disabled?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="group relative min-w-0">
      <button
        type="button"
        onClick={onOpen}
        disabled={disabled}
        className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-start gap-3 rounded-lg px-2 pt-3 text-left transition-colors enabled:hover:bg-glass-hover focus-visible:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
      >
        <span className="mt-0.5 flex shrink-0">{icon}</span>
        <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5 border-b border-glass-edge pb-3 group-last:border-transparent @min-[44rem]:group-[:nth-last-child(2):nth-child(odd)]:border-transparent">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[13px] font-medium">{name}</span>
            {badge}
          </span>
          <span className="truncate text-xs text-muted" title={description}>
            {description}
          </span>
          <span className="truncate text-xs text-muted/70">{byline}</span>
        </span>
      </button>
    </div>
  );
}
