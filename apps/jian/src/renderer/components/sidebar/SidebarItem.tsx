import type { LucideIcon } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';

const itemClass =
  'flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:text-ink';
const backgroundClass = 'hover:bg-glass-hover aria-[current=page]:bg-glass-press';

/** A shared sidebar row for a page button or an external link. */
export function SidebarItem({
  children,
  icon: Icon,
  iconPosition = 'start',
  current = false,
  withBackground = true,
  onClick,
  onDoubleClick,
  href,
  target,
  rel,
  className = '',
  title,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  iconPosition?: 'start' | 'end';
  current?: boolean;
  /** A row with multiple controls can own the background for the whole group. */
  withBackground?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onDoubleClick?: MouseEventHandler<HTMLButtonElement>;
  href?: string;
  target?: string;
  rel?: string;
  className?: string;
  title?: string;
}) {
  const icon = Icon ? (
    <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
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
  const classes = `${itemClass} ${withBackground ? backgroundClass : ''} ${className}`;

  return href ? (
    <a href={href} target={target} rel={rel} title={title} className={classes}>
      {content}
    </a>
  ) : (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      title={title}
      className={classes}
    >
      {content}
    </button>
  );
}
