import { useEffect, useState } from 'react';
import type { StepperProps } from './types';

type NavigationOptions = Pick<
  StepperProps,
  'step' | 'onStepChange' | 'onNext' | 'onFinalStepCompleted'
> & { initialStep: number; total: number; busy: boolean; nextDisabled: boolean };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The next step could not be completed. Try again.';
}

/** Runs step callbacks and keeps track of which steps are reachable during the flow. */
export function useStepperNavigation({
  step,
  initialStep,
  total,
  onStepChange,
  onNext,
  onFinalStepCompleted,
  busy,
  nextDisabled,
}: NavigationOptions) {
  const controlled = typeof step === 'number';
  const [internalStep, setInternalStep] = useState(initialStep);
  const currentStep = clamp(Math.round(controlled ? step : internalStep), 1, total + 1);
  const completed = currentStep > total;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [reached, setReached] = useState(currentStep);
  const maxReached = Math.max(reached, currentStep);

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

  return { currentStep, completed, pending, error, maxReached, moveTo, advance };
}
