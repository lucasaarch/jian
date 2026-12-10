import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { Pages } from '../shell/Pages';

function TransitionPage({ children }: { children: ReactNode }) {
  const still = useReducedMotion();
  const present = useIsPresent();

  return (
    <motion.div
      inert={!present}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      initial={{ opacity: still ? 1 : 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: still ? 1 : 0, transition: { duration: still ? 0 : 0.1 } }}
      transition={{ duration: still ? 0 : 0.24, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}

/** The old place exits before the next can take focus or register toolbar controls. */
export function WorkspacePages({ view, children }: { view: string; children: ReactNode }) {
  return (
    <AnimatePresence initial={false} mode="wait">
      <TransitionPage key={view}>
        <Pages place={{ view }}>{children}</Pages>
      </TransitionPage>
    </AnimatePresence>
  );
}
