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
import { type ReactElement, useRef, useState } from 'react';
import { toast } from 'sonner';
import { defaultBot, encodeBot } from '../../lib/botAvatar';
import { Step, type StepProps } from '../Stepper';
import { agentRoles } from './agentRoles';
import { ChannelStep } from './ChannelStep';
import { type IdentityDraft, IdentityStep } from './IdentityStep';
import { ProviderStep } from './ProviderStep';

export type CreationStep = 'provider' | 'identity' | 'channels';

/** What making an agent needs of the gateway. */
export interface AgentCreationProps {
  gatewayUrl: string;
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
        : provider.provider === active.provider
          ? false
          : provider.active,
  }));
}

/**
 * The steps an agent is made in, wherever that is: the first one, in the welcome, and any after it.
 * Whoever uses it puts them in a stepper, with others of its own around them if it has any.
 */
export function useAgentCreation({
  gatewayUrl,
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
}: AgentCreationProps) {
  const [providers, setProviders] = useState(initialProviders);
  const [draft, setDraft] = useState<IdentityDraft>(() => ({
    name: '',
    avatar: encodeBot(defaultBot),
    roleId: null,
  }));
  const [agentBusy, setAgentBusy] = useState(false);
  const [channelBusy, setChannelBusy] = useState(false);
  const [agent, setAgent] = useState<AgentSummary | null>(null);
  // A stepper finishes from the render that was pressed, before the new agent is in its state.
  const created = useRef<AgentSummary | null>(null);
  // Decided once: connecting the first one must not take the step away from under it.
  const [hadProvider] = useState(() => initialProviders.some((provider) => provider.active));
  const hasProvider = providers.some((provider) => provider.active);

  const create = async (): Promise<boolean> => {
    const role = agentRoles.find((item) => item.id === draft.roleId);
    if (!role) return false;

    setAgentBusy(true);
    try {
      const made = await onCreateAgent({
        name: draft.name.trim(),
        description: role.summary,
        role: role.id,
        instructions: null,
        avatar: draft.avatar,
        visibility: 'private',
        viewers: [],
      });
      setAgent(made);
      created.current = made;
      return true;
    } catch (error) {
      toast.error(messageOf(error));
      return false;
    } finally {
      setAgentBusy(false);
    }
  };

  const render = (id: CreationStep): ReactElement<StepProps> => {
    switch (id) {
      case 'provider':
        return (
          <Step
            key={id}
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
              onProviderActivated={(active) =>
                setProviders((current) => activateProvider(current, active))
              }
            />
          </Step>
        );
      case 'identity':
        return (
          <Step
            key={id}
            title="Your agent"
            description="Name your agent and choose a role to get started."
          >
            <IdentityStep draft={draft} change={setDraft} busy={agentBusy} />
          </Step>
        );
      case 'channels':
        return (
          <Step
            key={id}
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
    }
  };

  return {
    /** A gateway that is reached from elsewhere can also answer in other apps. */
    steps: ['identity', ...(mode === 'server' ? (['channels'] as const) : [])] as CreationStep[],
    hadProvider,
    render,
    /** What is going on from a step does, and whether it may. */
    next: (id: string | undefined) => (id === 'identity' ? create() : undefined),
    nextDisabled: (id: string | undefined) =>
      id === 'provider'
        ? !hasProvider
        : id === 'identity'
          ? !draft.name.trim() || !draft.roleId
          : false,
    busy: agentBusy || channelBusy,
    /** The agent exists by then: going back would create it again. */
    noWayBack: (id: string | undefined) => id === 'channels',
    created,
  };
}

/** How the last button of each step is called. */
export const completeText = (id: string | undefined) =>
  id === 'identity' ? 'Create agent' : 'Finish setup';
