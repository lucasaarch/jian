import { type RefObject, useEffect } from 'react';

const position = '--jian-shine-position';
const easingCurve = {
  smooth: 'ease-in-out',
  linear: 'linear',
  snappy: 'cubic-bezier(0.85, 0, 0.15, 1)',
};

export interface SweepOptions {
  speed: number;
  delay: number;
  angle: number;
  direction: 'left' | 'right';
  easing: keyof typeof easingCurve;
  trigger: 'loop' | 'hover' | 'view';
  yoyo: boolean;
  followPointer: boolean;
  pauseOnHover: boolean;
  disabled: boolean;
}

/**
 * The browser interpolates the highlight position. This effect starts or pauses
 * that animation only when visibility, motion preferences, or pointer input changes.
 */
export function useTextSweep(
  elementRef: RefObject<HTMLSpanElement | null>,
  margin: number,
  {
    speed,
    delay,
    angle,
    direction,
    easing,
    trigger,
    yoyo,
    followPointer,
    pauseOnHover,
    disabled,
  }: SweepOptions,
) {
  useEffect(() => {
    const element = elementRef.current;
    if (!element || disabled) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const forcedColors = window.matchMedia('(forced-colors: active)');
    const offLeft = `${-margin}%`;
    const offRight = `${100 + margin}%`;
    const start = direction === 'left' ? offRight : offLeft;
    const end = direction === 'left' ? offLeft : offRight;
    const duration = Math.max(0.1, speed) * 1_000;
    const loopPause = Math.max(0, delay) * 1_000;
    const canAnimate = () => !reducedMotion.matches && !forcedColors.matches;

    let sweep: Animation | undefined;
    let tracking: Animation | undefined;
    let visible = false;
    let hovering = false;
    let enteredView = false;

    function play(repeat: boolean) {
      sweep?.cancel();
      const rest = repeat ? loopPause : 0;
      const legDuration = duration + rest;
      const destinations = repeat && yoyo ? [end, start] : [end];
      const cycleDuration = legDuration * destinations.length;
      const curve = easingCurve[easing];
      const keyframes: Keyframe[] = [{ [position]: start, offset: 0, easing: curve }];
      // Explicit return legs give both ends the same pause. Alternating a single
      // animation would reverse the trailing pause along with the sweep.
      for (const [index, destination] of destinations.entries()) {
        keyframes.push({
          [position]: destination,
          offset: (index * legDuration + duration) / cycleDuration,
          easing: curve,
        });
        if (rest > 0) {
          keyframes.push({
            [position]: destination,
            offset: ((index + 1) * legDuration) / cycleDuration,
            easing: curve,
          });
        }
      }
      sweep = element?.animate(keyframes, {
        duration: cycleDuration,
        iterations: repeat ? Infinity : 1,
      });
    }

    function syncSweep() {
      if (!canAnimate()) {
        tracking?.cancel();
        sweep?.cancel();
        tracking = undefined;
        sweep = undefined;
        return;
      }
      if (!visible || (hovering && pauseOnHover && trigger !== 'hover')) {
        if (sweep?.playState === 'running') sweep.pause();
        return;
      }
      if (tracking) return;
      if (sweep?.playState === 'paused') {
        sweep.play();
      } else if (trigger === 'loop' && !sweep) {
        play(true);
      } else if (trigger === 'view' && !enteredView) {
        enteredView = true;
        play(false);
      }
    }

    function move(event: PointerEvent) {
      if (!element || !followPointer || !canAnimate()) return;
      const { left, top, width, height } = element.getBoundingClientRect();
      const radians = (angle * Math.PI) / 180;
      const horizontal = Math.sin(radians);
      const vertical = -Math.cos(radians);
      const span = Math.abs(width * horizontal) + Math.abs(height * vertical);
      if (span === 0) return;

      const x = event.clientX - left - width / 2;
      const y = event.clientY - top - height / 2;
      const target = 50 + (100 * (x * horizontal + y * vertical)) / span;
      const current = getComputedStyle(element).getPropertyValue(position);
      sweep?.cancel();
      sweep = undefined;
      tracking?.cancel();
      tracking = element.animate([{ [position]: current }, { [position]: `${target}%` }], {
        duration: 140,
        easing: 'ease-out',
        fill: 'forwards',
      });
    }

    function enter(event: PointerEvent) {
      hovering = true;
      if (followPointer) {
        move(event);
      } else if (trigger === 'hover' && canAnimate()) {
        play(false);
      } else {
        syncSweep();
      }
    }

    function leave() {
      hovering = false;
      if (!tracking || !element) {
        syncSweep();
        return;
      }

      const current = getComputedStyle(element).getPropertyValue(position);
      const exit = Number.parseFloat(current) < 50 ? offLeft : offRight;
      tracking.cancel();
      const departure = element.animate([{ [position]: current }, { [position]: exit }], {
        duration: 240,
        easing: 'ease-out',
      });
      tracking = departure;
      departure.onfinish = () => {
        if (tracking !== departure) return;
        tracking = undefined;
        syncSweep();
      };
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      syncSweep();
    });
    observer.observe(element);
    reducedMotion.addEventListener('change', syncSweep);
    forcedColors.addEventListener('change', syncSweep);
    element.addEventListener('pointerenter', enter);
    element.addEventListener('pointerleave', leave);
    if (followPointer) element.addEventListener('pointermove', move);

    return () => {
      tracking?.cancel();
      sweep?.cancel();
      observer.disconnect();
      reducedMotion.removeEventListener('change', syncSweep);
      forcedColors.removeEventListener('change', syncSweep);
      element.removeEventListener('pointerenter', enter);
      element.removeEventListener('pointerleave', leave);
      element.removeEventListener('pointermove', move);
    };
  }, [
    elementRef,
    margin,
    speed,
    delay,
    angle,
    direction,
    easing,
    trigger,
    yoyo,
    followPointer,
    pauseOnHover,
    disabled,
  ]);
}
