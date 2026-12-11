import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import type { ReactElement, ReactNode } from 'react';

/**
 * Mounted once for the app: tooltips under one provider share the open delay, so moving between
 * neighbours shows the next one at once. Nesting would split that group, hence not per Tooltip.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={600} closeDelay={0} timeout={300}>
      {children}
    </BaseTooltip.Provider>
  );
}

/**
 * A hint for an element: the child is the trigger itself. It is not the accessible name, so the
 * child keeps its own aria-label. The popup never takes the pointer.
 */
export function Tooltip({
  label,
  shortcut,
  side = 'top',
  children,
}: {
  label: string;
  /** Shown after the label as a muted key hint, e.g. "⌘,". */
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactElement<Record<string, unknown>>;
}) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={8} className="pointer-events-none z-50">
          <BaseTooltip.Popup
            role="tooltip"
            className="pointer-events-none flex origin-(--transform-origin) items-center gap-2 rounded-control border border-glass-edge bg-floating px-2 py-1 text-xs text-ink shadow-glass transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-ending-style:scale-95 data-ending-style:opacity-0 data-instant:duration-0 data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none"
          >
            {label}
            {shortcut ? <kbd className="font-sans text-muted">{shortcut}</kbd> : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
