import { motion, type Transition } from 'motion/react';
import type { ReactNode } from 'react';

export function ShellPanel({
  name,
  shown,
  width,
  settling,
  transition,
  animateEntry = false,
  blocked = false,
  drawerOffset,
  full = false,
  handle,
  children,
}: {
  name: 'Sidebar' | 'Inspector';
  shown: boolean;
  width: number;
  settling: boolean;
  transition: Transition;
  animateEntry?: boolean;
  blocked?: boolean;
  drawerOffset?: number;
  full?: boolean;
  handle: ReactNode;
  children: ReactNode;
}) {
  const position = drawerOffset === undefined ? 'relative' : 'absolute inset-y-0 z-20 shadow-glass';
  const alignment =
    name === 'Sidebar'
      ? `right-0 border-r border-glass-edge ${drawerOffset === undefined ? '' : 'wallpaper-drawer'}`
      : `left-0 ${full ? '' : 'border-l border-glass-edge'}`;

  return (
    <motion.aside
      aria-label={name}
      data-native-page-cover={drawerOffset === undefined ? undefined : ''}
      inert={!shown || blocked}
      initial={animateEntry ? { width: 0 } : false}
      animate={{ width: shown ? width : 0 }}
      transition={transition}
      style={{
        display: shown || settling ? undefined : 'none',
        left: drawerOffset,
        ...(shown && !settling ? { minWidth: width, maxWidth: width } : undefined),
      }}
      className={`${position} h-full shrink-0 overflow-hidden`}
    >
      {/* The panel reveals its full-size content without squeezing it during the transition. */}
      <div
        className={`wallpaper-glass absolute inset-y-0 flex flex-col bg-canvas ${alignment}`}
        style={{ width }}
      >
        {children}
      </div>
      {handle}
    </motion.aside>
  );
}
