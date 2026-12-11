import type { LucideIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
}

export function EmptyState({ title, description, icon: Icon, action }: EmptyStateProps) {
  const still = useReducedMotion();

  return (
    <motion.div
      initial={still ? false : { y: 4 }}
      animate={{ y: 0 }}
      transition={{ duration: still ? 0 : 0.16, ease: 'easeOut' }}
      className="grid w-full max-w-xs justify-items-center gap-4 text-center text-ink"
    >
      {Icon ? (
        <div
          aria-hidden="true"
          className="grid size-14 place-items-center rounded-panel border border-glass-edge bg-glass-hover"
        >
          <Icon size={26} strokeWidth={1.5} />
        </div>
      ) : null}
      <div className="grid w-full gap-1.5 wrap-anywhere">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-sm leading-relaxed text-muted">{description}</p> : null}
      </div>
      {action}
    </motion.div>
  );
}
