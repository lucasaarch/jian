import { type LucideIcon, SearchX } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { Button } from './Button';

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  placement?: 'standalone' | 'page' | 'section';
}

export function EmptyState({
  title,
  description,
  icon: Icon,
  action,
  placement = 'standalone',
}: EmptyStateProps) {
  const still = useReducedMotion();
  const compact = placement === 'section';
  const Heading = compact ? 'p' : placement === 'page' ? 'h2' : 'h1';
  const spacing = compact
    ? 'gap-2 py-5'
    : placement === 'page'
      ? 'min-h-[50dvh] content-center gap-4 py-8'
      : 'gap-4';

  return (
    <motion.div
      initial={still ? false : { y: 4 }}
      animate={{ y: 0 }}
      transition={{ duration: still ? 0 : 0.16, ease: 'easeOut' }}
      className={`mx-auto grid w-full max-w-xs justify-items-center text-center text-ink ${spacing}`}
    >
      {Icon ? (
        <div
          aria-hidden="true"
          className={`grid place-items-center rounded-panel border border-glass-edge bg-glass-hover ${compact ? 'size-9' : 'size-14'}`}
        >
          <Icon size={compact ? 18 : 26} strokeWidth={1.5} />
        </div>
      ) : null}
      <div className="grid w-full gap-1.5 wrap-anywhere">
        <Heading
          className={compact ? 'text-sm font-medium' : 'text-xl font-semibold tracking-tight'}
        >
          {title}
        </Heading>
        {description ? <p className="text-sm leading-relaxed text-muted">{description}</p> : null}
      </div>
      {action}
    </motion.div>
  );
}

export function NoMatches({
  title,
  onClear,
  searchOnly = false,
  description = searchOnly
    ? 'Try a different search.'
    : 'Try another search or adjust the filters.',
  placement = 'page',
}: {
  title: string;
  onClear: () => void;
  searchOnly?: boolean;
  description?: string;
  placement?: 'page' | 'section';
}) {
  return (
    <EmptyState
      placement={placement}
      icon={SearchX}
      title={title}
      description={description}
      action={
        <Button type="button" size="field" onClick={onClear}>
          {searchOnly ? 'Clear search' : 'Clear filters'}
        </Button>
      }
    />
  );
}
