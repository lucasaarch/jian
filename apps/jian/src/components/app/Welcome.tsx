import type { AgentSummary } from '@jian/protocol';
import { useState } from 'react';
import {
  type AgentCreationProps,
  type CreationStep,
  completeText,
  useAgentCreation,
} from '../creation/useAgentCreation';
import { Step, Stepper } from '../Stepper';
import { IntroStep } from '../welcome/IntroStep';

type StepId = 'intro' | CreationStep;

export interface WelcomeProps extends AgentCreationProps {
  onComplete: (agent: AgentSummary) => void;
}

/** The first run, shown only while the gateway has no agent: it ends with the first one made. */
export function Welcome({ onComplete, ...props }: WelcomeProps) {
  const creation = useAgentCreation(props);
  const [currentStep, setCurrentStep] = useState(1);
  const stepIds: StepId[] = ['intro', 'provider', ...creation.steps];
  const activeStepId = stepIds[currentStep - 1];

  const steps = stepIds.map((stepId) => {
    switch (stepId) {
      case 'intro':
        return (
          <Step key={stepId} title="Welcome" description="Set up your first Jian workspace.">
            <IntroStep />
          </Step>
        );
      default:
        return creation.render(stepId);
    }
  });

  return (
    <Stepper
      step={currentStep}
      onStepChange={setCurrentStep}
      onNext={(stepNumber) => creation.next(stepIds[stepNumber - 1])}
      onFinalStepCompleted={() => {
        const made = creation.created.current;
        if (made) onComplete(made);
      }}
      nextDisabled={creation.nextDisabled(activeStepId)}
      backButtonProps={{ disabled: creation.noWayBack(activeStepId) }}
      busy={creation.busy}
      indicator="bars"
      indicatorPosition="bottom"
      centerNextButton={activeStepId === 'intro'}
      frame={false}
      className="min-h-[calc(100vh-8.75rem)] select-none"
      width={800}
      nextButtonText={activeStepId === 'identity' ? 'Create agent' : 'Continue'}
      completeButtonText={completeText(activeStepId)}
    >
      {steps}
    </Stepper>
  );
}
