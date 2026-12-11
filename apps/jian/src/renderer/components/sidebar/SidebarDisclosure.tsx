import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

function DisclosureBody({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion();

  return (
    <motion.div
      className="grid min-w-0"
      initial={{ gridTemplateRows: '0fr', opacity: 0 }}
      animate={{ gridTemplateRows: '1fr', opacity: 1 }}
      exit={{ gridTemplateRows: '0fr', opacity: 0 }}
      transition={{ duration: still ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
      inert={!present}
      aria-hidden={!present || undefined}
    >
      {/* A grid track follows the current content as queries resolve during the transition. */}
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </motion.div>
  );
}

/** Keeps the body mounted only while expanded or finishing its exit animation. */
export function SidebarDisclosure({
  id,
  open,
  children,
}: {
  id: string;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <div id={id} className="min-w-0">
      <AnimatePresence initial={false}>
        {open ? <DisclosureBody key="body">{children}</DisclosureBody> : null}
      </AnimatePresence>
    </div>
  );
}
