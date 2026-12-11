import type { LucideIcon } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';

const itemClass =
  'flex w-full min-w-0 items-center text-left text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:text-ink';
const itemSizes = {
  default: 'min-h-8 gap-2 rounded-control px-2.5 py-1 text-sm',
  compact: 'min-h-7 gap-2 rounded-control px-2 py-0.5 text-sm',
};
const itemBackgrounds = {
  default: 'hover:bg-glass-hover aria-[current=page]:bg-glass-press',
  compact:
    'bg-glass-hover hover:bg-glass-press aria-[current=page]:bg-glass-press aria-[current=page]:font-medium',
};

/** A shared sidebar row for a page button or an external link. */
export function SidebarItem({
  children,
  icon: Icon,
  iconPosition = 'start',
  current = false,
  withBackground = true,
  compact = false,
  onClick,
  onDoubleClick,
  href,
  target,
  rel,
  className = '',
  title,
  'aria-expanded': expanded,
  'aria-controls': controls,
  'aria-description': description,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  iconPosition?: 'start' | 'end';
  current?: boolean;
  /** A row with multiple controls can own the background for the whole group. */
  withBackground?: boolean;
  compact?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onDoubleClick?: MouseEventHandler<HTMLButtonElement>;
  href?: string;
  target?: string;
  rel?: string;
  className?: string;
  title?: string;
  'aria-expanded'?: boolean;
  'aria-controls'?: string;
  'aria-description'?: string;
}) {
  const icon = Icon ? (
    <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
  ) : null;
  const content =
    iconPosition === 'end' ? (
      <>
        {children}
        {icon}
      </>
    ) : (
      <>
        {icon}
        {children}
      </>
    );
  const size = compact ? 'compact' : 'default';
  const classes = `${itemClass} ${itemSizes[size]} ${withBackground ? itemBackgrounds[size] : ''} ${className}`;

  return href ? (
    <a href={href} target={target} rel={rel} title={title} className={classes}>
      {content}
    </a>
  ) : (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-description={description}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      title={title}
      className={classes}
    >
      {content}
    </button>
  );
}
