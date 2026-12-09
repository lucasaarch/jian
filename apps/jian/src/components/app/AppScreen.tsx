import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { Toolbar } from '../Toolbar';

const settle = [0.23, 1, 0.32, 1] as const;

/** Animates top-level screen changes and adds the welcome toolbar to centered screens. */
export function AppScreen({
  centered = false,
  children,
}: {
  centered?: boolean;
  children: ReactNode;
}) {
  const still = useReducedMotion() ?? false;

  return (
    <motion.div
      className="absolute inset-0 flex flex-col"
      initial={{ opacity: 0, scale: still ? 1 : 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{
        opacity: 0,
        scale: still ? 1 : 0.96,
        transition: { duration: still ? 0.12 : 0.32, ease: 'easeIn' },
      }}
      transition={{ duration: still ? 0.12 : 0.6, ease: settle }}
    >
      {centered ? (
        <>
          <Toolbar />
          <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto overscroll-none px-5 py-12 md:px-12">
            {children}
          </div>
        </>
      ) : (
        children
      )}
    </motion.div>
  );
}
