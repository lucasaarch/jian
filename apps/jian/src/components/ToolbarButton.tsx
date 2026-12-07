import type { LucideIcon } from 'lucide-react';

interface ToolbarButtonProps {
  label: string;
  icon: LucideIcon;
  /** Its keys as the system writes them, for the title. */
  shortcut?: string;
  /** Whether what it opens is open. */
  expanded?: boolean;
  /** Whether the toggle is active. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export function ToolbarButton({
  label,
  icon: Icon,
  shortcut,
  expanded,
  pressed,
  disabled,
  onClick,
}: ToolbarButtonProps) {
  return (
    <button
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      disabled={disabled}
      className={`grid size-7 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-35 ${pressed ? 'bg-hover text-ink' : ''}`}
      onClick={onClick}
      title={shortcut ? `${label} (${shortcut})` : label}
      type="button"
    >
      <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
    </button>
  );
}
