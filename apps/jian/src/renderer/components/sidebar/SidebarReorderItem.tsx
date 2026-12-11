import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';

export function SidebarReorderItem({
  orderKey,
  children,
}: {
  orderKey: string;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  return (
    <motion.div
      className="min-w-0"
      layout={still ? false : 'position'}
      layoutDependency={orderKey}
      transition={{ layout: { duration: 0.24, ease: [0.22, 1, 0.36, 1] } }}
    >
      {children}
    </motion.div>
  );
}
