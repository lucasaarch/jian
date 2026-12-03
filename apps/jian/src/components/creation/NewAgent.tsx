import type { AgentSummary } from '@jian/protocol';
import { useEffect, useEffectEvent, useState } from 'react';
import { Stepper } from '../Stepper';
import {
  type AgentCreationProps,
  type CreationStep,
  completeText,
  useAgentCreation,
} from './useAgentCreation';

/** Another agent, made just as the first one was. */
export function NewAgent({
  onComplete,
  onCancel,
  ...props
}: AgentCreationProps & {
  onComplete: (agent: AgentSummary) => void;
  onCancel: () => void;
}) {
  const creation = useAgentCreation(props);
  const [currentStep, setCurrentStep] = useState(1);
  const stepIds: CreationStep[] = [
    ...(creation.hadProvider ? [] : (['provider'] as const)),
    ...creation.steps,
  ];
  const activeStepId = stepIds[currentStep - 1];

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || creation.busy) return;
    // What is open over it closes first; and an agent that was made is not left behind.
    if (document.querySelector('[role=dialog]') || creation.created.current) return;
    onCancel();
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  return (
    <Stepper
      aria-label="New agent"
      step={currentStep}
      onStepChange={setCurrentStep}
      onNext={(step) => creation.next(stepIds[step - 1])}
      onFinalStepCompleted={() => {
        if (creation.created.current) onComplete(creation.created.current);
      }}
      onCancel={onCancel}
      nextDisabled={creation.nextDisabled(activeStepId)}
      backButtonProps={{ disabled: creation.noWayBack(activeStepId) }}
      busy={creation.busy}
      indicator="bars"
      indicatorPosition="bottom"
      frame={false}
      className="min-h-[calc(100vh-8.75rem)] select-none"
      width={800}
      nextButtonText={activeStepId === 'identity' ? 'Create agent' : 'Continue'}
      completeButtonText={completeText(activeStepId)}
    >
      {stepIds.map(creation.render)}
    </Stepper>
  );
}
