import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotion,
  type Variants,
} from 'motion/react';
import { createContext, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Pages } from '../shell/Pages';

const EXIT_MS = 100;
export const WorkspacePageFade = createContext<Variants | undefined>(undefined);

function TransitionPage({
  children,
  onStalledExit,
}: {
  children: ReactNode;
  onStalledExit: () => void;
}) {
  const still = useReducedMotion();
  const present = useIsPresent();
  const hidden = still ? 1 : 0;
  const variants: Variants = {
    hidden: { opacity: hidden },
    visible: { opacity: 1, transition: { duration: still ? 0 : 0.24, ease: 'easeOut' } },
    exiting: { opacity: hidden, transition: { duration: still ? 0 : EXIT_MS / 1000 } },
  };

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
      variants={variants}
      initial="hidden"
      animate="visible"
      exit="exiting"
    >
      <WorkspacePageFade.Provider value={variants}>{children}</WorkspacePageFade.Provider>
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
