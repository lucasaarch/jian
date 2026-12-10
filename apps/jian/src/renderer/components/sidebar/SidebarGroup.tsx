import { ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { ToolbarButton } from '../ui/ToolbarButton';

/** A consistently spaced sidebar section, optionally collapsible. */
export function SidebarGroup({
  title,
  children,
  collapsible = false,
  open = true,
  onOpenChange,
  action,
  className = '',
}: {
  title: string;
  children: ReactNode;
  /** When true, the title controls whether this group's contents are shown. */
  collapsible?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  action?: ComponentProps<typeof ToolbarButton>;
  className?: string;
}) {
  return (
    <section aria-label={title} className={`grid min-w-0 grid-cols-1 gap-px ${className}`}>
      <div
        // The sidebar divider takes one pixel of the toolbar's right inset.
        className={`flex min-h-7 min-w-0 items-center justify-between gap-2 pl-2.5 ${action ? 'pr-0.75' : 'pr-3'}`}
      >
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => onOpenChange?.(!open)}
            className="group flex min-h-7 min-w-0 flex-1 items-center justify-between gap-1.5 text-left text-xs text-muted outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <span className="truncate">{title}</span>
            <ChevronRight
              size={14}
              aria-hidden="true"
              className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
            />
          </button>
        ) : (
          <h2 className="min-w-0 truncate text-xs font-normal text-muted">{title}</h2>
        )}
        {action ? <ToolbarButton {...action} tooltip={action.tooltip ?? action.label} /> : null}
      </div>
      {!collapsible || open ? (
        <div className="grid min-w-0 grid-cols-1 gap-px">{children}</div>
      ) : null}
    </section>
  );
}
