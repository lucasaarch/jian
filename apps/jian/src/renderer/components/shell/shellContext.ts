import { createContext, useContext, useMemo, useState } from 'react';

export type ColumnName = 'sidebar' | 'content' | 'inspector';
export type ToolbarPlacement = 'start' | 'principal' | 'end';

/** The places of one column that what is declared elsewhere is drawn in. */
export function useColumnSlots() {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [start, setStart] = useState<HTMLElement | null>(null);
  const [principal, setPrincipal] = useState<HTMLElement | null>(null);
  const [end, setEnd] = useState<HTMLElement | null>(null);
  return useMemo(
    () => ({ body, start, principal, end, setBody, setStart, setPrincipal, setEnd }),
    [body, start, principal, end],
  );
}
export type ColumnSlots = ReturnType<typeof useColumnSlots>;

export interface ShellValue {
  /** Beside the window's own buttons, over whichever column is there. */
  navigation: HTMLElement | null;
  /** The body of the rail of global places, when there is one. */
  rail: HTMLElement | null;
  columns: Record<ColumnName, ColumnSlots>;
  /** A view declared a column's content. Returns what takes it back. */
  declare: (
    column: 'sidebar' | 'inspector' | 'rail',
    veil?: boolean,
    onClose?: () => void,
  ) => () => void;
  sidebar: { declared: boolean; shown: boolean; toggle: () => void };
  inspector: {
    declared: boolean;
    shown: boolean;
    veil: boolean;
    documentOpen: boolean;
    toggle: () => void;
    showDefault: () => void;
  };
  compact: boolean;
  /** The shell is still opening around the newly created agent. */
  arriving: boolean;
  /** Keep the navigation slots populated while the whole shell closes. */
  closing: boolean;
}

export const ShellContext = createContext<ShellValue | null>(null);
/** Which column a view is in, so its toolbar items go to that column's toolbar. */
export const ColumnContext = createContext<ColumnName>('content');

/** What is open in the shell, and the way to open or close it, from any view inside. */
export function useShell(): ShellValue {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error('This view must be inside a Shell.');
  return shell;
}
