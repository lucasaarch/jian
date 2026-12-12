import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Pages } from '../shell/Pages';

const EXIT_MS = 100;

function TransitionPage({
  children,
  onStalledExit,
}: {
  children: ReactNode;
  onStalledExit: () => void;
}) {
  const still = useReducedMotion();
  const present = useIsPresent();

  useEffect(() => {
    if (present) return;
    // A suspended or interrupted animation must not leave the next page behind an inert one.
    const timer = window.setTimeout(onStalledExit, (still ? 0 : EXIT_MS) + 100);
    return () => window.clearTimeout(timer);
  }, [onStalledExit, present, still]);

  return (
    <motion.div
      inert={!present}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      initial={{ opacity: still ? 1 : 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: still ? 1 : 0, transition: { duration: still ? 0 : EXIT_MS / 1000 } }}
      transition={{ duration: still ? 0 : 0.24, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}

/** The old place exits before the next can take focus or register toolbar controls. */
export function WorkspacePages({ view, children }: { view: string; children: ReactNode }) {
  const [generation, setGeneration] = useState(0);
  const finishStalledExit = useCallback(() => setGeneration((value) => value + 1), []);
  return (
    <AnimatePresence key={generation} initial={false} mode="wait">
      <TransitionPage key={view} onStalledExit={finishStalledExit}>
        <Pages place={{ view }}>{children}</Pages>
      </TransitionPage>
    </AnimatePresence>
  );
}
