import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { type Highlight, loadHighlight, type Piece, plain } from '../../lib/highlight';

let ready: Highlight | undefined;

/** The lines of a text, told apart once there is what tells them. Until then they are as they are. */
export function useHighlight(text: string, language: string): Piece[][] {
  const [highlight, setHighlight] = useState<Highlight | undefined>(() => ready);
  useEffect(() => {
    if (highlight) return;
    let gone = false;
    loadHighlight()
      .then((loaded) => {
        ready = loaded;
        if (!gone) setHighlight(() => loaded);
      })
      .catch(() => {
        // It is read all the same, with no colours.
      });
    return () => {
      gone = true;
    };
  }, [highlight]);
  // Code that is being written is told apart as there is time for it.
  const settled = useDeferredValue(text);
  const lines = useMemo(
    () => (highlight ? highlight(settled, language) : plain(settled)),
    [highlight, settled, language],
  );
  return settled === text ? lines : plain(text);
}
