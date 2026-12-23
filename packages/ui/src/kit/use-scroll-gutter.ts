import { useLayoutEffect, useRef } from 'react';
import { watchSize } from '../lib/watch-size';

// With stable gutters on both edges, count the reserved space toward the content inset.
export function useScrollGutter(enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!enabled || !scroller) return;
    const align = () => {
      const gutter = (scroller.offsetWidth - scroller.clientWidth) / 2;
      scroller.style.setProperty('--scroll-gutter', `${gutter}px`);
    };
    align();
    return watchSize(align, scroller);
  }, [enabled]);
  return ref;
}
