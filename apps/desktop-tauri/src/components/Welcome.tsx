import type { AgentSummary } from '@jian/protocol';
import { useRef, useState } from 'react';
import {
  type AgentCreationProps,
  type CreationStep,
  completeText,
  useAgentCreation,
} from './creation/useAgentCreation';
import { Step, Stepper } from './Stepper';
import { ExistingAgentStep } from './welcome/ExistingAgentStep';
import { IntroStep } from './welcome/IntroStep';

type StepId = 'intro' | 'existing' | CreationStep;

export interface WelcomeProps extends AgentCreationProps {
  agents: AgentSummary[];
  onComplete: (agent: AgentSummary, existing: boolean) => void;
}

export function Welcome({ agents, onComplete, ...props }: WelcomeProps) {
  const creation = useAgentCreation(props);
  const [creatingNewAgent, setCreatingNewAgent] = useState(agents.length === 0);
  const [selectedAgentId, setSelectedAgentId] = useState(agents[0]?.id ?? '');
  const [currentStep, setCurrentStep] = useState(1);
  // The stepper finishes from the render that was pressed.
  const existing = useRef<AgentSummary | null>(null);
  const stepIds: StepId[] = [
    'intro',
    ...(agents.length > 0 && !creatingNewAgent ? (['existing'] as const) : []),
    ...(creatingNewAgent ? (['provider', ...creation.steps] as const) : []),
  ];
  const activeStepId = stepIds[currentStep - 1];

  const handleNext = (stepNumber: number) => {
    const stepId = stepIds[stepNumber - 1];
    if (stepId !== 'existing') return creation.next(stepId);
    const selected = agents.find((item) => item.id === selectedAgentId);
    if (!selected) return false;
    existing.current = selected;
  };

  const steps = stepIds.map((stepId) => {
    switch (stepId) {
      case 'intro':
        return (
          <Step key={stepId} title="Welcome" description="Set up your first Jian workspace.">
            <IntroStep />
          </Step>
        );
      case 'existing':
        return (
          <Step
            key={stepId}
            title="Choose an agent"
            description="Continue with one you already have, or start fresh."
          >
            <ExistingAgentStep
              agents={agents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              onCreate={() => setCreatingNewAgent(true)}
            />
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
      onNext={handleNext}
      onFinalStepCompleted={() => {
        const made = creation.created.current;
        if (made) onComplete(made, false);
        else if (existing.current) onComplete(existing.current, true);
      }}
      nextDisabled={
        activeStepId === 'existing'
          ? !agents.some((item) => item.id === selectedAgentId)
          : creation.nextDisabled(activeStepId)
      }
      backButtonProps={{ disabled: creation.noWayBack(activeStepId) }}
      busy={creation.busy}
      indicator="bars"
      indicatorPosition="bottom"
      centerNextButton={activeStepId === 'intro'}
      frame={false}
      className="min-h-[calc(100vh-8.75rem)] select-none"
      width={800}
      nextButtonText={activeStepId === 'identity' ? 'Create agent' : 'Continue'}
      completeButtonText={activeStepId === 'existing' ? 'Open agent' : completeText(activeStepId)}
    >
      {steps}
    </Stepper>
  );
}
