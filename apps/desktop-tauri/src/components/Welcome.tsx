import type {
  AgentSummary,
  ChannelAccountView,
  ChannelStateView,
  CodexDeviceLoginStarted,
  CreateAgentRequest,
  CreateChannelAccountRequest,
  CreateProviderRequest,
  GatewayMode,
  PairChannelRequest,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { defaultBot, encodeBot } from '../lib/botAvatar';
import { Step, Stepper } from './Stepper';
import { agentRoles } from './welcome/agentRoles';
import { ChannelStep } from './welcome/ChannelStep';
import { ExistingAgentStep } from './welcome/ExistingAgentStep';
import { type IdentityDraft, IdentityStep } from './welcome/IdentityStep';
import { IntroStep } from './welcome/IntroStep';
import { ProviderStep } from './welcome/ProviderStep';

type StepId = 'intro' | 'existing' | 'provider' | 'identity' | 'channels';

export interface WelcomeProps {
  gatewayUrl: string;
  agents: AgentSummary[];
  mode: GatewayMode;
  providers: ProviderAccountSummary[];
  onSaveProvider: (request: CreateProviderRequest) => Promise<ProviderAccountSummary>;
  onActivateProvider: (providerId: string) => Promise<ProviderAccountSummary>;
  onStartCodexDeviceLogin: (request: StartCodexDeviceLogin) => Promise<CodexDeviceLoginStarted>;
  onOpenAuthorizationUrl: (url: string) => Promise<void>;
  onCreateAgent: (request: CreateAgentRequest) => Promise<AgentSummary>;
  onListChannels: (agentId: string, signal?: AbortSignal) => Promise<ChannelAccountView[]>;
  onCreateChannel: (
    agentId: string,
    request: CreateChannelAccountRequest,
  ) => Promise<ChannelAccountView>;
  onPairChannel: (id: string, request: PairChannelRequest) => Promise<ChannelStateView>;
  onReadChannel: (id: string, signal?: AbortSignal) => Promise<ChannelStateView>;
  onComplete: (agent: AgentSummary, existing: boolean) => void;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim()
    ? error
    : 'Your agent could not be created. Try again.';
}

function activateProvider(
  current: ProviderAccountSummary[],
  active: ProviderAccountSummary,
): ProviderAccountSummary[] {
  const found = current.some((provider) => provider.id === active.id);
  const providers = found ? current : [...current, active];
  return providers.map((provider) => ({
    ...provider,
    active:
      provider.id === active.id
        ? true
        : provider.provider === active.provider && provider.mode === active.mode
          ? false
          : provider.active,
  }));
}

export function Welcome({
  gatewayUrl,
  agents,
  mode,
  providers: initialProviders,
  onSaveProvider,
  onActivateProvider,
  onStartCodexDeviceLogin,
  onOpenAuthorizationUrl,
  onCreateAgent,
  onListChannels,
  onCreateChannel,
  onPairChannel,
  onReadChannel,
  onComplete,
}: WelcomeProps) {
  const [providers, setProviders] = useState(initialProviders);
  const [creatingNewAgent, setCreatingNewAgent] = useState(agents.length === 0);
  const [selectedAgentId, setSelectedAgentId] = useState(agents[0]?.id ?? '');
  const [currentStep, setCurrentStep] = useState(1);
  const [draft, setDraft] = useState<IdentityDraft>(() => ({
    name: '',
    avatar: encodeBot(defaultBot),
    roleId: null,
  }));
  const [agentBusy, setAgentBusy] = useState(false);
  const [channelBusy, setChannelBusy] = useState(false);
  const [agent, setAgent] = useState<AgentSummary | null>(null);
  // The stepper finishes from the render that was pressed, before the new agent is in its state.
  const chosen = useRef<{ agent: AgentSummary; existing: boolean } | null>(null);
  const hasActiveProvider = providers.some((provider) => provider.active);
  const stepIds: StepId[] = [
    'intro',
    ...(agents.length > 0 && !creatingNewAgent ? (['existing'] as const) : []),
    ...(creatingNewAgent ? (['provider'] as const) : []),
    ...(creatingNewAgent ? (['identity'] as const) : []),
    ...(creatingNewAgent && mode === 'server' ? (['channels'] as const) : []),
  ];
  const activeStepId = stepIds[currentStep - 1];
  const providerActivated = (active: ProviderAccountSummary) =>
    setProviders((current) => activateProvider(current, active));

  const createAgent = async (): Promise<boolean> => {
    const role = agentRoles.find((item) => item.id === draft.roleId);
    if (!role) return false;

    setAgentBusy(true);
    try {
      const request: CreateAgentRequest = {
        name: draft.name.trim(),
        description: role.summary,
        instructions: role.instructions,
        avatar: draft.avatar,
        visibility: 'private',
        viewers: [],
      };
      const created = await onCreateAgent(request);
      setAgent(created);
      chosen.current = { agent: created, existing: false };
      return true;
    } catch (error) {
      toast.error(messageOf(error));
      return false;
    } finally {
      setAgentBusy(false);
    }
  };

  const handleNext = (stepNumber: number) => {
    const stepId = stepIds[stepNumber - 1];
    if (stepId === 'existing') {
      const selected = agents.find((item) => item.id === selectedAgentId);
      if (!selected) return false;
      chosen.current = { agent: selected, existing: true };
    }
    if (stepId === 'identity') return createAgent();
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
      case 'provider':
        return (
          <Step
            key={stepId}
            title="Provider"
            description="Choose the model service your agent will use."
          >
            <ProviderStep
              gatewayUrl={gatewayUrl}
              providers={providers}
              onSaveProvider={onSaveProvider}
              onActivateProvider={onActivateProvider}
              onStartCodexDeviceLogin={onStartCodexDeviceLogin}
              onOpenAuthorizationUrl={onOpenAuthorizationUrl}
              onProviderActivated={providerActivated}
            />
          </Step>
        );
      case 'identity':
        return (
          <Step
            key={stepId}
            title="Your agent"
            description="Name your agent and choose a role to get started."
          >
            <IdentityStep draft={draft} change={setDraft} busy={agentBusy} />
          </Step>
        );
      case 'channels':
        return (
          <Step
            key={stepId}
            title="Channels"
            description="Connect a channel now, or come back to this later."
          >
            {agent ? (
              <ChannelStep
                gatewayUrl={gatewayUrl}
                agentId={agent.id}
                listChannels={(signal) => onListChannels(agent.id, signal)}
                createChannel={(request) => onCreateChannel(agent.id, request)}
                pairChannel={onPairChannel}
                readChannel={(id, signal) => onReadChannel(id, signal)}
                onBusyChange={setChannelBusy}
              />
            ) : null}
          </Step>
        );
      default:
        return null;
    }
  });
  const nextDisabled =
    activeStepId === 'existing'
      ? !agents.some((item) => item.id === selectedAgentId)
      : activeStepId === 'provider'
        ? !hasActiveProvider
        : activeStepId === 'identity'
          ? !draft.name.trim() || !draft.roleId
          : false;
  const completeButtonText =
    activeStepId === 'identity'
      ? 'Create agent'
      : activeStepId === 'existing'
        ? 'Open agent'
        : 'Finish setup';

  return (
    <Stepper
      step={currentStep}
      onStepChange={setCurrentStep}
      onNext={handleNext}
      onFinalStepCompleted={() => {
        if (chosen.current) onComplete(chosen.current.agent, chosen.current.existing);
      }}
      nextDisabled={nextDisabled}
      // The agent exists by then: going back would create it again.
      backButtonProps={{ disabled: activeStepId === 'channels' }}
      busy={agentBusy || channelBusy}
      indicator="bars"
      indicatorPosition="bottom"
      centerNextButton={activeStepId === 'intro'}
      frame={false}
      className="min-h-[calc(100vh-8.75rem)] select-none"
      width={800}
      nextButtonText={activeStepId === 'identity' ? 'Create agent' : 'Continue'}
      completeButtonText={completeButtonText}
    >
      {steps}
    </Stepper>
  );
}
