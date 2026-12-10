import { useLayoutEffect, useRef, useState } from 'react';
import { motionEase, prefersReducedMotion } from '../../lib/animation/panes';
import type { StepperHeaderProps } from './types';

interface IndicatorLayoutOptions {
  vertical: boolean;
  labelled: boolean;
  frame: boolean;
  total: number;
  kind: StepperHeaderProps['kind'];
  currentStep: number;
  completed: boolean;
}

/** Measures the label space and aligns the selected step's highlight with its segment. */
export function useStepperIndicatorLayout({
  vertical,
  labelled,
  frame,
  total,
  kind,
  currentStep,
  completed,
}: IndicatorLayoutOptions) {
  const rootRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const gliderRef = useRef<HTMLSpanElement>(null);
  const markerRefs = useRef<(HTMLElement | null)[]>([]);
  const titleRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const labelWidths = useRef<number[]>([]);
  const tightRef = useRef(false);
  const placedRef = useRef(false);
  const [compact, setCompact] = useState(false);
  const [tight, setTight] = useState(false);
  tightRef.current = tight;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Frame and indicator changes replace or resize the measured track.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const folded = vertical && root.clientWidth < 520;
      setCompact(folded);
      const track = trackRef.current;
      if (!track || !labelled || (vertical && !folded)) {
        setTight(false);
        return;
      }
      const segments = markerRefs.current.slice(0, total);
      if (!tightRef.current) {
        segments.forEach((segment, index) => {
          const title = titleRefs.current[index];
          labelWidths.current[index] =
            title && segment?.contains(title) ? title.scrollWidth + 8 : 0;
        });
      }
      const badges = segments.reduce(
        (sum, segment) =>
          sum + (segment?.firstElementChild?.getBoundingClientRect().width ?? 22) + 20,
        0,
      );
      const labels = labelWidths.current
        .slice(0, total)
        .reduce((sum, value) => sum + (value || 0), 0);
      const room = track.clientWidth - 8 - 4 * Math.max(0, total - 1);
      setTight(badges + labels > room + 0.5);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [vertical, labelled, frame, total, kind]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Rail and label changes can move the selected segment without changing the active step.
  useLayoutEffect(() => {
    const track = trackRef.current;
    const glider = gliderRef.current;
    if (!track || !glider) return;
    const place = (animate: boolean) => {
      const segment = markerRefs.current[Math.min(currentStep, total) - 1];
      if (!segment) return;
      const easing = motionEase();
      glider.style.transition = animate
        ? `transform 560ms ${easing}, width 560ms ${easing}, height 560ms ${easing}, opacity 200ms ease`
        : 'opacity 200ms ease';
      glider.style.transform = `translate3d(${segment.offsetLeft}px, ${segment.offsetTop}px, 0)`;
      glider.style.width = `${segment.offsetWidth}px`;
      glider.style.height = `${segment.offsetHeight}px`;
      glider.style.opacity = completed ? '0' : '1';
    };
    place(placedRef.current && !prefersReducedMotion());
    placedRef.current = true;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => place(false));
    observer.observe(track);
    return () => observer.disconnect();
  }, [currentStep, total, completed, kind, labelled, vertical, compact, tight]);

  return {
    rootRef,
    rail: vertical && !compact,
    tight,
    setTrackRef(element: HTMLDivElement | null) {
      trackRef.current = element;
    },
    setGliderRef(element: HTMLSpanElement | null) {
      gliderRef.current = element;
    },
    setMarkerRef(index: number, element: HTMLElement | null) {
      markerRefs.current[index] = element;
    },
    setTitleRef(index: number, element: HTMLSpanElement | null) {
      titleRefs.current[index] = element;
    },
  };
}
