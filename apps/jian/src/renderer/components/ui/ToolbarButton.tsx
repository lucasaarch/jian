import type { LucideIcon } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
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
  caption?: ReactNode;
  iconTone?: 'good' | 'bad';
  compact?: boolean;
  /** Keeps the toolbar size with the corner radius of a field. */
  variant?: 'icon' | 'field';
  filled?: boolean;
  /** Overrides the label shown in the tooltip, including on a disabled button. */
  tooltip?: string;
  /** Its keys as the system writes them, for the title. */
  shortcut?: string;
  /** Whether what it opens is open. */
  expanded?: boolean;
  /** Whether the toggle is active. */
  pressed?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export function ToolbarButton({
  label,
  icon: Icon,
  caption,
  iconTone,
  compact = false,
  variant = 'icon',
  filled = false,
  tooltip,
  shortcut,
  expanded,
  pressed,
  disabled,
  onClick,
  ...buttonProps
}: ToolbarButtonProps) {
  const size = caption
    ? 'relative inline-flex h-7 min-w-7 items-center justify-center gap-1.5 px-1.5'
    : compact
      ? 'grid size-5 place-items-center'
      : 'grid size-7 place-items-center';
  const shape = variant === 'field' ? 'rounded-control border border-transparent' : 'rounded-full';
  const button = (
    <button
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      disabled={disabled}
      className={`${size} ${shape} shrink-0 text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:bg-glass-press active:text-ink disabled:pointer-events-none disabled:opacity-35 aria-pressed:bg-glass-press aria-pressed:text-ink [app-region:no-drag]`}
      onClick={onClick}
      type="button"
      {...buttonProps}
    >
      <Icon
        aria-hidden="true"
        className={iconTone === 'good' ? 'text-good' : iconTone === 'bad' ? 'text-bad' : undefined}
        size={compact ? 12 : 16}
        strokeWidth={1.5}
        fill={filled ? 'currentColor' : undefined}
      />
      {caption}
    </button>
  );

  return (
    <Tooltip label={tooltip ?? label} shortcut={shortcut}>
      {disabled && tooltip !== undefined ? (
        <span className="inline-flex shrink-0">{button}</span>
      ) : (
        button
      )}
    </Tooltip>
  );
}
