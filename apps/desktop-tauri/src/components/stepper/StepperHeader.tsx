import { Check } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { StepperHeaderProps } from './types';

const BADGE_CLASS =
  'grid size-[22px] shrink-0 place-items-center rounded-full text-[11.5px] leading-none font-semibold tabular-nums text-muted shadow-[inset_0_0_0_1px_var(--glass-edge)] transition-[background-color,box-shadow,color] duration-150 data-[status=active]:text-ink data-[status=active]:shadow-[inset_0_0_0_1.5px_var(--ink)] data-[status=complete]:bg-accent data-[status=complete]:text-canvas data-[status=complete]:shadow-none';
const TRACK_CLASS = 'relative flex gap-1 rounded-[var(--stepper-well-radius)] bg-glass-hover p-1';
const GLIDER_CLASS =
  'pointer-events-none absolute top-0 left-0 rounded-[var(--stepper-tile-radius)] border border-glass-edge bg-glass shadow-glass';
const SEGMENT_CLASS =
  'relative box-border flex min-w-0 cursor-pointer items-center justify-center gap-2 rounded-[var(--stepper-tile-radius)] border-0 bg-transparent px-2.5 font-[inherit] text-muted transition-colors duration-200 hover:bg-glass-hover disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';
const TITLE_CLASS =
  'overflow-hidden text-[13px] leading-[1.2] font-semibold text-ellipsis whitespace-nowrap transition-colors duration-200';
const DESCRIPTION_CLASS =
  'overflow-hidden text-xs leading-[1.35] text-ellipsis whitespace-nowrap text-muted';
const DOT_CLASS =
  'group/dot grid size-[22px] cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';
const DOT_MARK_CLASS =
  'size-2 rounded-full bg-glass-edge transition-[background-color,transform] duration-[450ms] [transition-timing-function:var(--stepper-spring)] data-[status=active]:scale-[1.3] data-[status=active]:bg-accent data-[status=complete]:bg-muted motion-reduce:transition-none group-hover/dot:scale-[1.3]';
const BAR_CLASS =
  'group/bar flex h-[18px] flex-1 cursor-pointer items-center border-0 bg-transparent p-0 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';
const BAR_TRACK_CLASS =
  'relative h-1 w-full overflow-hidden rounded-full bg-glass-edge group-hover/bar:bg-muted';
const BAR_FILL_CLASS =
  'absolute inset-0 origin-left scale-x-0 bg-accent transition-transform duration-[560ms] [transition-timing-function:var(--stepper-spring)] data-[filled]:scale-x-100 motion-reduce:transition-none';
const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)';

function AnimatedCheck() {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const path = ref.current?.querySelector('path');
    if (!path || typeof path.animate !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    path.style.strokeDasharray = '24';
    const animation = path.animate([{ strokeDashoffset: 24 }, { strokeDashoffset: 0 }], {
      duration: 360,
      easing: SETTLE,
    });
    return () => animation.cancel();
  }, []);

  return (
    <span ref={ref} className="grid place-items-center" aria-hidden="true">
      <Check size={14} strokeWidth={2.4} />
    </span>
  );
}

export function StepperHeader({
  steps,
  currentStep,
  kind,
  rail,
  tight,
  disableStepIndicators,
  linear,
  maxReached,
  renderStepIndicator,
  onStepClick,
  setTrackRef,
  setGliderRef,
  setMarkerRef,
  setTitleRef,
}: StepperHeaderProps) {
  const reachable = (number: number) =>
    !disableStepIndicators &&
    number !== currentStep &&
    (!linear || number <= Math.min(maxReached, steps.length));

  if (kind === 'dots') {
    return (
      <div className="flex justify-center gap-[2px]">
        {steps.map((entry, index) => {
          const number = index + 1;
          const status =
            number < currentStep ? 'complete' : number === currentStep ? 'active' : 'upcoming';
          const title =
            typeof entry.props.title === 'string' ? entry.props.title : `Step ${number}`;
          return (
            <button
              key={number}
              type="button"
              className={DOT_CLASS}
              data-status={status}
              aria-label={`Step ${number}: ${title}`}
              aria-current={number === currentStep ? 'step' : undefined}
              disabled={!reachable(number)}
              onClick={() => onStepClick(number)}
            >
              <span className={DOT_MARK_CLASS} data-status={status} />
            </button>
          );
        })}
      </div>
    );
  }

  if (kind === 'bars') {
    return (
      <div className="flex gap-1.5">
        {steps.map((entry, index) => {
          const number = index + 1;
          const status =
            number < currentStep ? 'complete' : number === currentStep ? 'active' : 'upcoming';
          const title =
            typeof entry.props.title === 'string' ? entry.props.title : `Step ${number}`;
          return (
            <button
              key={number}
              type="button"
              className={BAR_CLASS}
              data-status={status}
              aria-label={`Step ${number}: ${title}`}
              aria-current={number === currentStep ? 'step' : undefined}
              disabled={!reachable(number)}
              onClick={() => onStepClick(number)}
            >
              <span className={BAR_TRACK_CLASS}>
                <span
                  className={BAR_FILL_CLASS}
                  data-filled={number <= currentStep ? '' : undefined}
                />
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      ref={setTrackRef}
      className={`${TRACK_CLASS} ${rail ? 'flex-1 flex-col' : ''}`}
      data-layout={rail ? 'rail' : 'row'}
    >
      <span ref={setGliderRef} className={`${GLIDER_CLASS} opacity-0`} aria-hidden="true" />
      {steps.map((entry, index) => {
        const number = index + 1;
        const status =
          number < currentStep ? 'complete' : number === currentStep ? 'active' : 'upcoming';
        const title = entry.props.title;
        const text = title && !(tight && !rail) && (
          <span className={`flex min-w-0 flex-col gap-[2px] text-left ${rail ? 'pt-[3px]' : ''}`}>
            <span
              ref={(element) => setTitleRef(index, element)}
              className={`${TITLE_CLASS} ${status === 'upcoming' ? 'text-muted' : 'text-ink'}`}
              data-status={status}
            >
              {title}
            </span>
            {rail && entry.props.description ? (
              <span className={DESCRIPTION_CLASS}>{entry.props.description}</span>
            ) : null}
          </span>
        );
        const segmentClass = `${SEGMENT_CLASS} ${rail ? 'h-auto flex-none items-start justify-start gap-2.5 p-2.5' : 'h-10 flex-[1_1_auto]'}`;
        if (renderStepIndicator) {
          return (
            <div
              key={number}
              ref={(element) => setMarkerRef(index, element)}
              className={segmentClass}
              data-status={status}
            >
              {renderStepIndicator({ step: number, currentStep, onStepClick })}
              {text}
            </div>
          );
        }
        return (
          <button
            key={number}
            ref={(element) => setMarkerRef(index, element)}
            type="button"
            className={segmentClass}
            data-status={status}
            aria-label={typeof title === 'string' ? `Step ${number}: ${title}` : `Step ${number}`}
            aria-current={number === currentStep ? 'step' : undefined}
            disabled={!reachable(number)}
            onClick={() => onStepClick(number)}
          >
            <span className={BADGE_CLASS} data-status={status}>
              {status === 'complete' ? (
                <AnimatedCheck />
              ) : entry.props.icon ? (
                <span className="grid place-items-center">{entry.props.icon}</span>
              ) : (
                number
              )}
            </span>
            {text}
          </button>
        );
      })}
    </div>
  );
}
