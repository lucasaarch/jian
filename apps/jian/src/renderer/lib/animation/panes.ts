const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const FALLBACK_SPRING = 'cubic-bezier(0.34, 1.4, 0.64, 1)';

export const SPRING =
  'linear(0, 0.0603, 0.2033, 0.3821, 0.5633, 0.7258, 0.8584, 0.9574, 1.0242, 1.0634, 1.0809, 1.0828, 1.0747, 1.0613, 1.046, 1.0313, 1.0186, 1.0085, 1.0012, 0.9965, 0.994, 0.9931, 0.9933, 0.9941, 0.9953, 0.9966, 0.9978, 0.9988, 1)';

export function motionEase(): string {
  return typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', 'linear(0, 1)')
    ? SPRING
    : FALLBACK_SPRING;
}

export const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Clears transforms and sizes from an interrupted transition before measuring the next one. */
export function cancelPaneAnimations(...elements: (HTMLElement | null)[]): void {
  for (const element of elements) {
    for (const animation of element?.getAnimations() ?? []) animation.cancel();
  }
}

/** The height of what holds the panes, from one pane's to the next one's. */
export function resizeViewport(viewport: HTMLElement, from: number, to: number) {
  if (Math.abs(from - to) <= 0.5) return;
  const reduced = prefersReducedMotion();
  viewport.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: reduced ? 200 : 560,
    easing: reduced ? SETTLE : motionEase(),
  });
}

/**
 * One pane gives way to another: the leaving one slips out, and the entering one springs in from
 * the side of `direction`. Without `slide` they only fade. Calls `finish` once the leaving pane is
 * gone, and returns what stops waiting for it.
 */
export function swapPanes({
  entering,
  leaving,
  direction,
  slide,
  axis = 'X',
  finish,
}: {
  entering: HTMLElement | null;
  leaving: HTMLElement | null;
  direction: number;
  slide: boolean;
  axis?: 'X' | 'Y';
  finish: () => void;
}): () => void {
  let timeout: number | undefined;
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timeout);
    finish();
  };
  const shift = slide ? 36 : 0;
  if (entering) {
    if (shift) {
      entering.animate(
        [{ transform: `translate${axis}(${direction * shift}px)` }, { transform: 'none' }],
        { duration: 560, easing: motionEase() },
      );
    }
    entering.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }], {
      duration: 420,
      easing: 'ease-out',
    });
  }
  if (leaving) {
    leaving.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 140,
      easing: 'cubic-bezier(0.2, 0, 0.4, 1)',
      fill: 'forwards',
    });
    const exit = leaving.animate(
      [{ transform: 'none' }, { transform: `translate${axis}(${-direction * shift}px)` }],
      { duration: 200, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
    );
    timeout = window.setTimeout(done, 700);
    exit.onfinish = done;
  } else {
    done();
  }
  return () => window.clearTimeout(timeout);
}
