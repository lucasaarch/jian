import { motion, type Transition } from 'motion/react';
import type { ReactNode } from 'react';
import { Veil } from '../ui/Veil';
import { ColumnContext, type ColumnName, type ColumnSlots } from './shellContext';
import { INSPECTOR_EDGE, toolbarGapStyle } from './useShellLayout';
import './shell.css';

const toolbarSlot = 'flex h-full min-w-0 items-center';

/**
 * Each column has a draggable toolbar. Content using `under-toolbar` scrolls beneath its veil.
 */
export function ShellColumn({
  name,
  slots,
  insetStart,
  insetEnd,
  transition,
  veil = true,
  children,
}: {
  name: ColumnName;
  slots: ColumnSlots;
  /** Room kept for what the shell or the system draws over the toolbar's ends, in pixels. */
  insetStart: number;
  insetEnd: number;
  transition: Transition;
  veil?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      {veil ? (
        <Veil
          edge="top"
          className={`top-0 z-10 ${name === 'inspector' ? 'h-16' : 'h-20 [--veil:var(--canvas)]'}`}
        />
      ) : null}
      <motion.header
        data-toolbar={name}
        initial={false}
        animate={{ paddingLeft: insetStart, paddingRight: insetEnd }}
        transition={transition}
        className={`shell-drag-region absolute inset-x-0 top-0 z-10 grid h-11 items-center text-ink select-none ${name === 'inspector' ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'}`}
        style={toolbarGapStyle}
      >
        <div ref={slots.setStart} className={toolbarSlot} style={toolbarGapStyle} />
        <div
          ref={slots.setPrincipal}
          className={`${toolbarSlot} justify-center`}
          style={toolbarGapStyle}
        />
        <div
          ref={slots.setEnd}
          className={`${toolbarSlot} justify-end`}
          style={{
            ...toolbarGapStyle,
            // Align the inspector toggle with its close button without moving the column title.
            marginRight: name === 'content' ? INSPECTOR_EDGE - insetEnd : undefined,
          }}
        />
      </motion.header>
      <div
        ref={slots.setBody}
        className="relative flex min-h-0 flex-1 flex-col pt-(--toolbar) [--toolbar:2.75rem]"
      >
        <ColumnContext.Provider value={name}>{children}</ColumnContext.Provider>
      </div>
    </>
  );
}
