import { motion, useIsPresent, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { NAVIGATION_EXIT_S } from '../shell/useShellLayout';
import { WindowTitleBar } from '../shell/WindowTitleBar';

/** A window-wide scene. The outgoing scene stays visible for the shared layout transition. */
export function WorkspaceScene({ bare, children }: { bare: boolean; children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion();

  return (
    <motion.div
      className={`absolute inset-0 flex flex-col ${bare ? '' : 'wallpaper-glass'}`}
      style={{ zIndex: present ? 1 : 0 }}
      inert={!present}
      exit={{
        opacity: 0,
        transition: { duration: still ? 0 : 0.2, delay: bare && !still ? NAVIGATION_EXIT_S : 0 },
      }}
      transition={{ duration: still ? 0 : 0.2, ease: 'easeOut' }}
    >
      {bare ? (
        children
      ) : (
        <>
          <WindowTitleBar />
          <motion.div
            layoutScroll
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
          >
            {children}
          </motion.div>
        </>
      )}
    </motion.div>
  );
}
