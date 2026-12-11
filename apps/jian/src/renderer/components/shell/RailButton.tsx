import type { LucideIcon } from 'lucide-react';
import { Tooltip } from '../ui/Tooltip';

/** One of the app's global places in the rail. Icon only: the name is its label and tooltip. */
export function RailButton({
  icon: Icon,
  label,
  shortcut,
  keyShortcuts,
  current = false,
  onClick,
}: {
  icon: LucideIcon;
  /** The name, also the tooltip text. */
  label: string;
  /** Shown in the tooltip as a key hint, e.g. '⌘1'. */
  shortcut?: string;
  /** The space-separated ARIA key combinations. */
  keyShortcuts?: string;
  current?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} shortcut={shortcut} side="right">
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={keyShortcuts ?? shortcut}
        aria-current={current ? 'page' : undefined}
        onClick={onClick}
        className="grid size-9 shrink-0 place-items-center rounded-control text-muted transition-colors select-none hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink"
      >
        <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
