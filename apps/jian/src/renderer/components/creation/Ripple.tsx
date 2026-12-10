import { type RefObject, useEffect, useRef } from 'react';

import { animateRipple } from '../../lib/animation/ripple';

/**
 * One wave train over its positioned parent, from the middle of `source` after `delay` seconds.
 * A decoration: without WebGL 2 it draws nothing.
 */
export function Ripple({
  source,
  delay,
}: {
  source: RefObject<HTMLElement | null>;
  delay: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (canvas.current) return animateRipple(canvas.current, () => source.current, delay);
  }, [delay, source]);

  return (
    // Fades towards the toolbar, whose edge would cut the waves in a straight line.
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_bottom,transparent,black_9rem)]"
    >
      <canvas ref={canvas} className="size-full" />
    </div>
  );
}
