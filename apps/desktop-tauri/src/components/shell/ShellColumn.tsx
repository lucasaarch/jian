import { motion, type Transition } from 'motion/react';
import type { ReactNode } from 'react';
import { ColumnContext, type ColumnName, type ColumnSlots } from './shellContext';

/**
 * One column: its toolbar, and under it whatever it holds. The window moves by the toolbar, so
 * every empty part of it carries the drag region: Tauri looks only at the element pressed.
 */
export function ShellColumn({
  name,
  slots,
  insetStart,
  insetEnd,
  transition,
  children,
}: {
  name: ColumnName;
  slots: ColumnSlots;
  /** Room kept for what the shell or the system draws over the toolbar's ends, in pixels. */
  insetStart: number;
  insetEnd: number;
  transition: Transition;
  children?: ReactNode;
}) {
  return (
    <>
      <motion.header
        data-toolbar={name}
        data-tauri-drag-region=""
        initial={false}
        animate={{ paddingLeft: insetStart, paddingRight: insetEnd }}
        transition={transition}
        className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-ink select-none"
      >
        <div
          ref={slots.setStart}
          data-tauri-drag-region=""
          className="flex h-full min-w-0 items-center gap-1"
        />
        <div
          ref={slots.setPrincipal}
          data-tauri-drag-region=""
          className="flex h-full min-w-0 items-center justify-center gap-1"
        />
        <div
          ref={slots.setEnd}
          data-tauri-drag-region=""
          className="flex h-full min-w-0 items-center justify-end gap-1"
        />
      </motion.header>
      <div ref={slots.setBody} className="relative flex min-h-0 flex-1 flex-col">
        <ColumnContext.Provider value={name}>{children}</ColumnContext.Provider>
      </div>
    </>
  );
}
