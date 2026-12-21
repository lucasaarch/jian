import { useIsPresent } from 'motion/react';
import { type ReactNode, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ColumnContext, type ToolbarPlacement, useShell } from './shellContext';

function Column({
  name,
  veil = false,
  onClose,
  children,
}: {
  name: 'sidebar' | 'inspector';
  veil?: boolean;
  onClose?: () => void;
  children: ReactNode;
}) {
  const { columns, declare, closing } = useShell();
  const target = columns[name].body;
  const present = useIsPresent() || closing;
  const closeRef = useRef(onClose);

  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  const close = useCallback(() => closeRef.current?.(), []);
  const hasClose = onClose !== undefined;

  useLayoutEffect(
    () => (present ? declare(name, veil, hasClose ? close : undefined) : undefined),
    [close, declare, hasClose, name, present, veil],
  );

  return target && present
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
 * The rail of the app's global places at the window's left edge. It is hidden with the sidebar.
 * Put the bottom group in an element with `mt-auto`.
 */
export function Rail({ children }: { children: ReactNode }) {
  const { rail, declare, closing } = useShell();
  const present = useIsPresent() || closing;

  useLayoutEffect(() => (present ? declare('rail') : undefined), [declare, present]);

  return rail && present ? createPortal(children, rail) : null;
}

/**
 * What the inspector holds. The veil is opt-in because content such as a browser must stay crisp
 * behind its toolbar. A view that declares none has no inspector.
 */
export function Inspector({
  children,
  veil = false,
  onClose,
}: {
  children: ReactNode;
  veil?: boolean;
  /** A document opens the Inspector only while selected, independent of the chat preference. */
  onClose?: () => void;
}) {
  return (
    <Column name="inspector" veil={veil} onClose={onClose}>
      {children}
    </Column>
  );
}

/**
 * Something for the toolbar of the column it is declared in: the content's, or the sidebar's or
 * the inspectors when inside one. `navigation` is the window's instead: at its top left, over the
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
  // What a page that leaves put there goes at once: it would stand beside the next one's.
  const present = useIsPresent();

  return target && present ? createPortal(children, target) : null;
}
