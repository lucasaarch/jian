import { useCallback, useState } from 'react';

export function useOverlaySelection<T>() {
  const [entry, setEntry] = useState<{ selection: T; open: boolean }>();
  const show = useCallback((selection: T) => setEntry({ selection, open: true }), []);
  const close = useCallback(() => {
    // Keep the selection mounted so the overlay can animate out with its content intact.
    setEntry((current) => (current?.open ? { ...current, open: false } : current));
  }, []);
  const onExitComplete = useCallback(() => {
    setEntry((current) => (current === entry ? undefined : current));
  }, [entry]);

  return { selection: entry?.selection, open: entry?.open ?? false, show, close, onExitComplete };
}
