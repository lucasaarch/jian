import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const NEAR_PX = 80;

/**
 * Keeps a conversation at its end as it grows, unless the person went up to read; and keeps what
 * they are reading where it is as older messages come in above it. `first` is the first message
 * shown: another one means older ones came in.
 */
export function useStickToEnd(first: string | undefined) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const stuck = useRef(true);
  const height = useRef(0);
  const shown = useRef(first);

  useLayoutEffect(() => {
    if (!scroller) return;
    if (shown.current && shown.current !== first && !stuck.current) {
      scroller.scrollTop += scroller.scrollHeight - height.current;
    }
    shown.current = first;
    height.current = scroller.scrollHeight;
  });

  useLayoutEffect(() => {
    if (!scroller || !content) return;
    const follow = () => {
      if (stuck.current) scroller.scrollTop = scroller.scrollHeight;
      height.current = scroller.scrollHeight;
    };
    follow();
    // The content as it is written, and the room for it as the composer grows.
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    observer.observe(scroller);
    let top = scroller.scrollTop;
    const moved = () => {
      const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_PX;
      // Far from the end without having gone up, it is the end that went down.
      if (near || scroller.scrollTop < top) stuck.current = near;
      top = scroller.scrollTop;
    };
    scroller.addEventListener('scroll', moved, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', moved);
    };
  }, [scroller, content]);

  const scrollToEnd = useCallback(() => {
    stuck.current = true;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [scroller]);

  return { setScroller, setContent, scrollToEnd };
}
