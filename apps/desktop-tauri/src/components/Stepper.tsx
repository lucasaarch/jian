import { ArrowLeft, ArrowRight, LoaderCircle } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  Children,
  type CSSProperties,
  type HTMLAttributes,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from './Button';
import { StepperHeader } from './stepper/StepperHeader';
import type { StepIndicatorProps, StepProps } from './stepper/types';

export type { StepProps } from './stepper/types';

interface StepperProps
  extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'className' | 'style'> {
  children?: ReactNode;
  step?: number;
  initialStep?: number;
  onStepChange?: (step: number) => void;
  onNext?: (step: number) => boolean | undefined | Promise<boolean | undefined>;
  onFinalStepCompleted?: () => void;
  indicator?: 'numbers' | 'dots' | 'bars';
  indicatorPosition?: 'top' | 'bottom';
  orientation?: 'horizontal' | 'vertical';
  transition?: 'slide' | 'fade' | 'none';
  linear?: boolean;
  disableStepIndicators?: boolean;
  renderStepIndicator?: (props: StepIndicatorProps) => ReactNode;
  showFooter?: boolean;
  centerNextButton?: boolean;
  backButtonText?: string;
  nextButtonText?: string;
  completeButtonText?: string;
  backButtonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  nextButtonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  completedContent?: ReactNode;
  nextDisabled?: boolean;
  busy?: boolean;
  frame?: boolean;
  radius?: number;
  width?: number | string;
  className?: string;
  stepCircleContainerClassName?: string;
  stepContainerClassName?: string;
  contentClassName?: string;
  footerClassName?: string;
  style?: CSSProperties;
}

interface View {
  step: number;
  previous: number | null;
  direction: number;
  id: number;
}

const SPRING =
  'linear(0, 0.0603, 0.2033, 0.3821, 0.5633, 0.7258, 0.8584, 0.9574, 1.0242, 1.0634, 1.0809, 1.0828, 1.0747, 1.0613, 1.046, 1.0313, 1.0186, 1.0085, 1.0012, 0.9965, 0.994, 0.9931, 0.9933, 0.9941, 0.9953, 0.9966, 0.9978, 0.9988, 1)';
const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const FALLBACK_SPRING = 'cubic-bezier(0.34, 1.4, 0.64, 1)';
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const cssSize = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);

const VIEWPORT_CLASS = 'relative -my-1.5 mx-[calc(var(--stepper-bleed)*-1)] overflow-hidden';
const PANE_CLASS = 'box-border px-[var(--stepper-bleed)] py-1.5 outline-none';
const FOOTER_CLASS = 'flex items-center justify-center gap-3 pt-5';

function motionEase(): string {
  return typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', 'linear(0, 1)')
    ? SPRING
    : FALLBACK_SPRING;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The next step could not be completed. Try again.';
}

export function Step({ children }: StepProps) {
  return <div className="min-w-0">{children}</div>;
}

export function Stepper({
  children,
  step,
  initialStep = 1,
  onStepChange,
  onNext,
  onFinalStepCompleted,
  indicator = 'numbers',
  indicatorPosition = 'top',
  orientation = 'horizontal',
  transition = 'slide',
  linear = false,
  disableStepIndicators = false,
  renderStepIndicator,
  showFooter = true,
  centerNextButton = false,
  backButtonText = 'Back',
  nextButtonText = 'Continue',
  completeButtonText = 'Complete',
  backButtonProps = {},
  nextButtonProps = {},
  completedContent,
  nextDisabled = false,
  busy = false,
  frame = true,
  radius = 24,
  width = 440,
  className = '',
  stepCircleContainerClassName = '',
  stepContainerClassName = '',
  contentClassName = '',
  footerClassName = '',
  style,
  ...rest
}: StepperProps) {
  const steps = Children.toArray(children).filter(isValidElement) as ReactElement<StepProps>[];
  const total = steps.length;
  const controlled = typeof step === 'number';
  const [internalStep, setInternalStep] = useState(initialStep);
  const currentStep = clamp(Math.round(controlled ? step : internalStep), 1, total + 1);
  const completed = currentStep > total;
  const centeredFooter = centerNextButton && currentStep === 1;
  const vertical = orientation === 'vertical';
  const kind = vertical ? 'numbers' : indicator;
  const labelled = steps.some((item) => Boolean(item.props.title));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [compact, setCompact] = useState(false);
  const [tight, setTight] = useState(false);
  const [reached, setReached] = useState(currentStep);
  const maxReached = Math.max(reached, currentStep);
  const rail = vertical && !compact;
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

  const rootRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const gliderRef = useRef<HTMLSpanElement>(null);
  const markerRefs = useRef<(HTMLElement | null)[]>([]);
  const titleRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const leavingRef = useRef<HTMLDivElement>(null);
  const heightRef = useRef(0);
  const labelWidths = useRef<number[]>([]);
  const tightRef = useRef(false);
  const placedRef = useRef(false);
  tightRef.current = tight;

  useEffect(() => {
    if (currentStep > reached) setReached(currentStep);
  }, [currentStep, reached]);

  const moveTo = (target: number) => {
    const next = clamp(target, 1, total + 1);
    if (next === currentStep) return;
    if (!controlled) setInternalStep(next);
    setError('');
    if (next > total) {
      onFinalStepCompleted?.();
    } else {
      onStepChange?.(next);
    }
  };

  const advance = async () => {
    if (nextDisabled || busy || pending || completed) return;
    setError('');
    try {
      const result = onNext?.(currentStep);
      if (result && typeof result === 'object') {
        setPending(true);
        const allowed = await result;
        if (allowed !== false) moveTo(currentStep + 1);
      } else if (result !== false) {
        moveTo(currentStep + 1);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  useIsomorphicLayoutEffect(() => {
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

  useIsomorphicLayoutEffect(() => {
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

  useIsomorphicLayoutEffect(() => {
    if (view.id === 0) return;
    const viewport = viewportRef.current;
    const pane = paneRef.current;
    const leaving = leavingRef.current;
    const id = view.id;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mode = transition === 'none' ? 'none' : reduced ? 'fade' : transition;
    let finished = false;
    let timeout: number | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
      setView((state) => (state.id === id ? { ...state, previous: null } : state));
    };
    if (leaving && pane && leaving.contains(document.activeElement)) {
      pane.focus({ preventScroll: true });
    }
    if (!viewport || typeof viewport.animate !== 'function' || mode === 'none') {
      finish();
      return;
    }
    for (const element of [viewport, pane, leaving]) {
      element?.getAnimations().forEach((animation) => {
        animation.cancel();
      });
    }
    const from = heightRef.current;
    const to = viewport.offsetHeight;
    const easing = motionEase();
    if (Math.abs(from - to) > 0.5) {
      viewport.animate([{ height: `${from}px` }, { height: `${to}px` }], {
        duration: reduced ? 200 : 560,
        easing: reduced ? SETTLE : easing,
      });
    }
    const axis = vertical ? 'Y' : 'X';
    const shift = mode === 'slide' ? 36 : 0;
    if (pane) {
      if (shift) {
        pane.animate(
          [{ transform: `translate${axis}(${view.direction * shift}px)` }, { transform: 'none' }],
          { duration: 560, easing },
        );
      }
      pane.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }], {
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
        [{ transform: 'none' }, { transform: `translate${axis}(${-view.direction * shift}px)` }],
        { duration: 200, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
      );
      timeout = window.setTimeout(finish, 700);
      exit.onfinish = finish;
    } else {
      finish();
    }
    return () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [view.id, transition, vertical]);

  useIsomorphicLayoutEffect(() => {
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
    place(placedRef.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    placedRef.current = true;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => place(false));
    observer.observe(track);
    return () => observer.disconnect();
  }, [currentStep, total, completed, kind, labelled, vertical, compact, tight]);

  if (total === 0) return null;

  const current = steps[currentStep - 1];
  const paneContent = (number: number) =>
    number > total ? (completedContent ?? null) : steps[number - 1];
  const isLast = currentStep === total;
  const nextLabel = isLast ? completeButtonText : nextButtonText;
  const {
    className: backClassName = '',
    onClick: onBackClick,
    disabled: backDisabled = false,
    ...backRest
  } = backButtonProps;
  const {
    className: nextClassName = '',
    onClick: onNextClick,
    disabled: buttonNextDisabled = false,
    ...nextRest
  } = nextButtonProps;
  const rootStyle = {
    '--stepper-radius': `${Math.max(0, radius)}px`,
    '--stepper-spring': SPRING,
    '--stepper-width': cssSize(width),
    '--stepper-well-radius': 'max(6px, calc(var(--stepper-radius) - 8px))',
    '--stepper-tile-radius': 'max(4px, calc(var(--stepper-well-radius) - 4px))',
    '--stepper-bleed': frame ? '20px' : '8px',
    '--stepper-inset': frame ? '12px' : '0px',
    borderRadius: `${Math.max(0, radius)}px`,
    ...style,
  } as CSSProperties;
  const stepIndicator = (
    <StepperHeader
      steps={steps}
      currentStep={currentStep}
      kind={kind}
      rail={rail}
      tight={tight}
      disableStepIndicators={disableStepIndicators}
      linear={linear}
      maxReached={maxReached}
      renderStepIndicator={renderStepIndicator}
      onStepClick={moveTo}
      setTrackRef={(element) => {
        trackRef.current = element;
      }}
      setGliderRef={(element) => {
        gliderRef.current = element;
      }}
      setMarkerRef={(index, element) => {
        markerRefs.current[index] = element;
      }}
      setTitleRef={(index, element) => {
        titleRefs.current[index] = element;
      }}
    />
  );

  return (
    <section
      {...rest}
      ref={rootRef}
      aria-label="Welcome setup"
      className={`relative box-border flex w-[min(100%,var(--stepper-width))] max-w-full min-w-0 text-ink [-webkit-tap-highlight-color:transparent] ${rail ? 'flex-row items-stretch' : 'flex-col'} ${frame ? 'border border-glass-edge bg-glass p-2 shadow-glass backdrop-blur-xl' : ''} ${stepCircleContainerClassName} ${className}`
        .replace(/\s+/g, ' ')
        .trim()}
      data-completed={completed ? '' : undefined}
      style={rootStyle}
    >
      {!completed && indicatorPosition === 'top' ? (
        <div
          className={`${kind === 'numbers' ? '' : 'px-[var(--stepper-inset)] pt-[var(--stepper-inset)]'} ${rail ? 'flex w-[212px] max-w-[42%] flex-none' : ''} ${stepContainerClassName}`
            .replace(/\s+/g, ' ')
            .trim()}
        >
          {stepIndicator}
        </div>
      ) : null}
      <div
        className={`flex min-w-0 flex-col ${rail ? 'flex-1 pt-[var(--stepper-inset)] pr-[var(--stepper-inset)] pb-[var(--stepper-inset)] pl-5' : 'px-[var(--stepper-inset)] pt-5 pb-[var(--stepper-inset)]'} ${indicatorPosition === 'bottom' ? 'flex-1 justify-center' : ''}`}
      >
        <div
          ref={viewportRef}
          className={`${VIEWPORT_CLASS} ${contentClassName}`.trim()}
          aria-live="polite"
        >
          {view.previous !== null ? (
            <div
              key={view.id - 1}
              ref={leavingRef}
              className={`${PANE_CLASS} pointer-events-none absolute inset-x-0 top-0`}
              aria-hidden="true"
            >
              {paneContent(view.previous)}
            </div>
          ) : null}
          <div key={view.id} ref={paneRef} className={PANE_CLASS} tabIndex={-1}>
            {completed ? completedContent : current?.props.children}
          </div>
        </div>
        {showFooter ? (
          <div
            className={`grid transition-[grid-template-rows,opacity] duration-500 motion-reduce:transition-none ${completed ? 'pointer-events-none grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]'}`}
            aria-hidden={completed || undefined}
          >
            <div className={`min-h-0 ${completed ? 'overflow-hidden' : ''}`}>
              <footer
                className={`${centeredFooter ? 'grid grid-cols-[1fr_auto_1fr] items-center gap-3 pt-5' : FOOTER_CLASS} ${footerClassName}`.trim()}
              >
                {currentStep > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    {...backRest}
                    className={`${centeredFooter ? 'col-start-1' : ''} ${backClassName}`.trim()}
                    disabled={pending || busy || backDisabled}
                    tabIndex={completed ? -1 : backRest.tabIndex}
                    onClick={(event) => {
                      onBackClick?.(event);
                      if (!event.defaultPrevented) moveTo(currentStep - 1);
                    }}
                  >
                    <ArrowLeft size={16} aria-hidden="true" />
                    <span>{backButtonText}</span>
                  </Button>
                ) : null}
                <div
                  className={`${centeredFooter ? 'col-start-2' : ''} grid justify-items-center gap-1`}
                >
                  {error ? (
                    <p role="alert" className="text-xs text-bad">
                      {error}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="primary"
                    {...nextRest}
                    className={`${nextClassName}`.trim()}
                    disabled={nextDisabled || busy || pending || buttonNextDisabled}
                    tabIndex={completed ? -1 : nextRest.tabIndex}
                    onClick={(event) => {
                      onNextClick?.(event);
                      if (!event.defaultPrevented) void advance();
                    }}
                  >
                    {pending || busy ? (
                      <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                    ) : null}
                    <span>{nextLabel}</span>
                    {!pending && !busy ? <ArrowRight size={16} aria-hidden="true" /> : null}
                  </Button>
                </div>
              </footer>
            </div>
          </div>
        ) : null}
      </div>
      {!completed && indicatorPosition === 'bottom' ? (
        <div
          className={`mx-auto mt-5 w-full max-w-32 px-[var(--stepper-inset)] ${stepContainerClassName}`
            .replace(/\s+/g, ' ')
            .trim()}
        >
          {stepIndicator}
        </div>
      ) : null}
      {frame ? (
        <span
          className="pointer-events-none absolute inset-0 z-[2] rounded-[inherit] shadow-[inset_0_0_0_1px_var(--glass-edge)]"
          aria-hidden="true"
        />
      ) : null}
    </section>
  );
}
