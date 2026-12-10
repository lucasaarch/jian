import type { LucideIcon } from 'lucide-react';
import type { ComponentPropsWithoutRef } from 'react';

export function SidebarAction({
  icon: Icon,
  label,
  title = label,
  className = '',
  ...props
}: Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'type' | 'aria-label'> & {
  icon: LucideIcon;
  label: string;
}) {
  return (
    <button
      {...props}
      type="button"
      aria-label={label}
      title={title}
      className={`grid size-7 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 ${className}`.trim()}
    >
      <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
