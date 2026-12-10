import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

function DisclosureBody({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const still = useReducedMotion();

  return (
    <motion.div
      className="overflow-clip"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: still ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
      inert={!present}
      aria-hidden={!present || undefined}
    >
      {children}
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
