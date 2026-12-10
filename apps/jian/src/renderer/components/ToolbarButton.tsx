import type { LucideIcon } from 'lucide-react';
import type { ComponentPropsWithRef } from 'react';
import { Tooltip } from './Tooltip';

interface ToolbarButtonProps
  extends Omit<
    ComponentPropsWithRef<'button'>,
    | 'aria-expanded'
    | 'aria-label'
    | 'aria-pressed'
    | 'className'
    | 'disabled'
    | 'onClick'
    | 'title'
    | 'type'
  > {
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
  ...buttonProps
}: ToolbarButtonProps) {
  return (
    <Tooltip label={label} shortcut={shortcut}>
      <button
        aria-label={label}
        aria-expanded={expanded}
        aria-pressed={pressed}
        disabled={disabled}
        className={`grid size-7 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-35 [app-region:no-drag] ${pressed ? 'bg-hover text-ink' : ''}`}
        onClick={onClick}
        type="button"
        {...buttonProps}
      >
        <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
      </button>
    </Tooltip>
  );
}
