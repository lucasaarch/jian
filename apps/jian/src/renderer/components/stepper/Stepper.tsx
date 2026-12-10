import { Children, type CSSProperties, isValidElement, type ReactElement } from 'react';
import { SPRING } from '../../lib/animation/panes';
import { StepperFooter } from './StepperFooter';
import { StepperHeader } from './StepperHeader';
import { StepperPanes } from './StepperPanes';
import type { StepProps, StepperProps } from './types';
import { useStepperIndicatorLayout } from './useStepperIndicatorLayout';
import { useStepperNavigation } from './useStepperNavigation';

export type { StepProps } from './types';

const cssSize = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);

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
  onCancel,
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
  const { currentStep, completed, pending, error, maxReached, moveTo, advance } =
    useStepperNavigation({
      step,
      initialStep,
      total,
      onStepChange,
      onNext,
      onFinalStepCompleted,
      busy,
      nextDisabled,
    });
  const vertical = orientation === 'vertical';
  const kind = vertical ? 'numbers' : indicator;
  const labelled = steps.some((item) => Boolean(item.props.title));
  const { rootRef, rail, tight, ...indicatorRefs } = useStepperIndicatorLayout({
    vertical,
    labelled,
    frame,
    total,
    kind,
    currentStep,
    completed,
  });

  if (!total) return null;

  const nextLabel = currentStep === total ? completeButtonText : nextButtonText;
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
      disableStepIndicators={disableStepIndicators || pending || busy}
      linear={linear}
      maxReached={maxReached}
      renderStepIndicator={renderStepIndicator}
      onStepClick={moveTo}
      {...indicatorRefs}
    />
  );

  return (
    <section
      aria-label="Welcome setup"
      {...rest}
      ref={rootRef}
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
        <StepperPanes
          steps={steps}
          currentStep={currentStep}
          completedContent={completedContent}
          className={contentClassName}
          transition={transition}
          vertical={vertical}
        />
        {showFooter ? (
          <StepperFooter
            completed={completed}
            centeredFooter={centerNextButton && currentStep === 1}
            busy={pending || busy}
            error={error}
            nextDisabled={nextDisabled}
            backLabel={currentStep > 1 ? backButtonText : 'Cancel'}
            nextLabel={nextLabel}
            footerClassName={footerClassName}
            backButtonProps={backButtonProps}
            nextButtonProps={nextButtonProps}
            onBack={currentStep > 1 ? () => moveTo(currentStep - 1) : onCancel}
            onNext={advance}
          />
        ) : null}
      </div>
      {/* Of one step alone there is nothing to tell. */}
      {!completed && indicatorPosition === 'bottom' && total > 1 ? (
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
