import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

const settle = [0.23, 1, 0.32, 1] as const;
const FAR_PX = 28;

/** What fills a column and comes into it from one side, as a place that is beside the last one. */
export function Slide({
  from,
  children,
}: {
  /** Null when it is just there. Decided as it is mounted. */
  from: 'left' | 'right' | null;
  children: ReactNode;
}) {
  const still = useReducedMotion() ?? false;
  return (
    <motion.div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      initial={
        from === null ? false : { opacity: 0, x: still ? 0 : from === 'right' ? FAR_PX : -FAR_PX }
      }
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: still ? 0.12 : 0.38, ease: settle }}
    >
      {children}
    </motion.div>
  );
}
