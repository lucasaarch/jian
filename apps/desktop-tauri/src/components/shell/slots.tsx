import { type ReactNode, useContext, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ColumnContext, type ToolbarPlacement, useShell } from './shellContext';

function Column({ name, children }: { name: 'sidebar' | 'inspector'; children: ReactNode }) {
  const { columns, declare } = useShell();
  const target = columns[name].body;

  useLayoutEffect(() => declare(name), [declare, name]);

  return target
    ? createPortal(<ColumnContext.Provider value={name}>{children}</ColumnContext.Provider>, target)
    : null;
}

/**
 * What the sidebar holds, declared by whichever view has it to show. The shell gives it the
 * column's whole height and nothing else: it lays itself out and scrolls as it likes.
 */
export function Sidebar({ children }: { children: ReactNode }) {
  return <Column name="sidebar">{children}</Column>;
}

/**
 * What the inspector holds. Declared by the view it is about, with that view's state at hand; a
 * view that declares none has no inspector, and no button for one.
 */
export function Inspector({ children }: { children: ReactNode }) {
  return <Column name="inspector">{children}</Column>;
}

/**
 * Something for the toolbar of the column it is declared in: the content's, or the sidebar's or
 * the inspector's when inside one. `navigation` is the window's instead: at its top left, over the
 * sidebar, and still there when the sidebar is away. Items of one placement stand in the order
 * they were mounted.
 */
export function ToolbarItem({
  placement = 'end',
  children,
}: {
  placement?: ToolbarPlacement | 'navigation';
  children: ReactNode;
}) {
  const { columns, navigation } = useShell();
  const column = columns[useContext(ColumnContext)];
  const target = placement === 'navigation' ? navigation : column[placement];

  return target ? createPortal(children, target) : null;
}
