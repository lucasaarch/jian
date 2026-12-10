import { type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  cancelPaneAnimations,
  prefersReducedMotion,
  resizeViewport,
  swapPanes,
} from '../../lib/animation/panes';
import type { StepProps, StepperProps } from './types';

interface View {
  step: number;
  previous: number | null;
  direction: number;
  id: number;
}

interface PaneOptions {
  transition: NonNullable<StepperProps['transition']>;
  vertical: boolean;
  currentStep: number;
}

const VIEWPORT_CLASS = 'relative -my-1.5 mx-[calc(var(--stepper-bleed)*-1)] overflow-hidden';
const PANE_CLASS = 'box-border px-[var(--stepper-bleed)] py-1.5 outline-none';

/** Keeps the previous step mounted and inert while the entering step takes its place. */
function usePaneTransition({ currentStep, transition, vertical }: PaneOptions) {
  const [view, setView] = useState<View>({
    step: currentStep,
    previous: null,
    direction: 1,
    id: 0,
  });
  if (view.step !== currentStep) {
    setView({
      step: currentStep,
      previous: view.step,
      direction: currentStep > view.step ? 1 : -1,
      id: view.id + 1,
    });
  }

  const viewportRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const leavingRef = useRef<HTMLDivElement>(null);
  const heightRef = useRef(0);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    heightRef.current = viewport.offsetHeight;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      heightRef.current = viewport.offsetHeight;
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (view.id === 0) return;
    const viewport = viewportRef.current;
    const pane = paneRef.current;
    const leaving = leavingRef.current;
    const id = view.id;
    const mode = transition === 'none' ? 'none' : prefersReducedMotion() ? 'fade' : transition;
    const finish = () =>
      setView((state) => (state.id === id ? { ...state, previous: null } : state));
    if (leaving && pane && leaving.contains(document.activeElement)) {
      pane.focus({ preventScroll: true });
    }
    if (!viewport || typeof viewport.animate !== 'function' || mode === 'none') {
      finish();
      return;
    }
    cancelPaneAnimations(viewport, pane, leaving);
    resizeViewport(viewport, heightRef.current, viewport.offsetHeight);
    return swapPanes({
      entering: pane,
      leaving,
      direction: view.direction,
      slide: mode === 'slide',
      axis: vertical ? 'Y' : 'X',
      finish,
    });
  }, [view.id, view.direction, transition, vertical]);

  return { view, viewportRef, paneRef, leavingRef };
}

interface StepperPanesProps extends PaneOptions {
  steps: ReactElement<StepProps>[];
  completedContent?: ReactNode;
  className: string;
}

export function StepperPanes({
  steps,
  completedContent,
  className,
  currentStep,
  ...motion
}: StepperPanesProps) {
  const { view, viewportRef, paneRef, leavingRef } = usePaneTransition({ currentStep, ...motion });
  const paneContent = (step: number) =>
    step > steps.length ? completedContent : steps[step - 1]?.props.children;

  return (
    <div ref={viewportRef} className={`${VIEWPORT_CLASS} ${className}`.trim()} aria-live="polite">
      {view.previous !== null ? (
        <div
          key={view.id - 1}
          ref={leavingRef}
          className={`${PANE_CLASS} pointer-events-none absolute inset-x-0 top-0`}
          inert
          aria-hidden="true"
        >
          {paneContent(view.previous)}
        </div>
      ) : null}
      <div key={view.id} ref={paneRef} className={PANE_CLASS} tabIndex={-1}>
        {paneContent(currentStep)}
      </div>
    </div>
  );
}
