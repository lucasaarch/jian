import type { CreateAgentResponse, ListProvidersResponse } from '@jian/protocol';
import { useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';
import { type AgentCreation, useAgentCreation } from '../../hooks/agents/useAgentCreation';
import { ProviderStep } from '../providers/ProviderStep';
import { Step, Stepper } from '../stepper/Stepper';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { IdentityStep } from './IdentityStep';

function CreationSteps({
  creation,
  providers,
  onCancel,
}: {
  creation: AgentCreation;
  providers: ListProvidersResponse;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(1);
  // Connecting a provider must not take that step away while it is still on screen.
  const [needsProvider] = useState(() => !providers.some(({ active }) => active));
  const connecting = needsProvider && step === 1;

  return (
    <Stepper
      aria-label="New agent"
      step={step}
      onStepChange={setStep}
      onNext={connecting ? undefined : creation.submit}
      onCancel={onCancel}
      nextDisabled={connecting ? !providers.some(({ active }) => active) : !creation.canCreate}
      disableStepIndicators={creation.busy}
      busy={creation.busy}
      linear
      indicator="bars"
      indicatorPosition="bottom"
      frame={false}
      className="min-h-[calc(100vh-8.75rem)] select-none"
      width={800}
      nextButtonText="Continue"
      completeButtonText="Create agent"
    >
      {needsProvider ? (
        <Step title="Provider" description="Choose the model service your agent will use.">
          <ProviderStep
            gatewayId={creation.destination.id}
            providers={providers}
            onBusyChange={creation.setProviderBusy}
          />
        </Step>
      ) : null}
      <Step title="Your agent" description="Name your agent and choose a role to get started.">
        <IdentityStep draft={creation.draft} change={creation.setDraft} busy={creation.busy} />
      </Step>
    </Stepper>
  );
}

function GatewayPicker({
  gateways,
  creation,
}: {
  gateways: GatewayConnection[];
  creation: AgentCreation;
}) {
  const { destination, available, busy, selectGateway } = creation;
  if (available && gateways.length === 1) return null;
  if (!gateways.length) return null;

  return (
    <div className="absolute top-3 z-10 flex items-center gap-2 px-5 text-sm text-muted">
      <span>Gateway</span>
      <div className="w-40 max-w-full shrink-0">
        <Select
          look="field"
          compact
          label="Gateway"
          value={available ? destination.id : null}
          placeholder={destination.name}
          options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
          searchLabel="Search gateways"
          disabled={busy}
          onChange={(value) => {
            const gateway = gateways.find(({ id }) => id === value);
            if (gateway) selectGateway(gateway);
          }}
        />
      </div>
    </div>
  );
}

/** The full-window creation form. Only the selected gateway's accounts are observed. */
export function NewAgent(props: {
  gateways: GatewayConnection[];
  initialGateway: GatewayConnection;
  onCancel: () => void;
  onComplete: (gatewayId: string, agent: CreateAgentResponse) => void;
}) {
  const creation = useAgentCreation(props);
  const { available, busy, destination, providers } = creation;

  return (
    <div className="relative grid min-h-full place-items-center px-5 py-12 md:px-12">
      <GatewayPicker gateways={props.gateways} creation={creation} />
      {available && providers.data ? (
        <CreationSteps
          key={destination.id}
          creation={creation}
          providers={providers.data.filter(({ provider }) => provider !== 'replicate')}
          onCancel={props.onCancel}
        />
      ) : (
        <section aria-label="New agent" className="grid justify-items-center gap-4 text-center">
          {available && providers.isPending ? (
            <p role="status" className="text-sm text-muted">
              Loading model providers…
            </p>
          ) : (
            <p role="alert" className="text-sm text-bad">
              {available ? 'Could not load model providers.' : `${destination.name} is offline.`}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={props.onCancel}>
              Cancel
            </Button>
            {available && providers.isError ? (
              <Button type="button" onClick={() => void providers.refetch()}>
                Try again
              </Button>
            ) : null}
          </div>
        </section>
      )}
    </div>
  );
}
