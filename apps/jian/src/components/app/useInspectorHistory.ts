import { useLayoutEffect, useRef } from 'react';
import { useShellStore } from '../../stores/shellStore';

/** Restores the inspector's open state when moving back to a history entry. */
export function useInspectorHistory(entryKey: number) {
  const openByEntry = useRef(new Map<number, boolean>());
  const currentEntry = useRef<number | null>(null);

  useLayoutEffect(() => {
    const previous = currentEntry.current;
    const shell = useShellStore.getState();
    if (previous !== null) openByEntry.current.set(previous, shell.inspectorOpen);
    const restored = previous === null ? false : (openByEntry.current.get(entryKey) ?? false);
    currentEntry.current = entryKey;
    if (shell.inspectorOpen !== restored) useShellStore.getState().set({ inspectorOpen: restored });
  }, [entryKey]);
}
