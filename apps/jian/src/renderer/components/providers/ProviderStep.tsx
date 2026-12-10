import type { ListProvidersResponse } from '@jian/protocol';
import { useProviderStep } from '../../hooks/providers/useProviderStep';
import { providerChoices } from '../../lib/providers/catalog';
import { ProviderCard } from './ProviderCard';
import { ProviderConnectDialog } from './ProviderConnectDialog';

export function ProviderStep({
  gatewayId,
  providers,
  onBusyChange,
}: {
  gatewayId: string;
  providers: ListProvidersResponse;
  onBusyChange: (busy: boolean) => void;
}) {
  const { provider, open, setOpen, locked, error, activate, connect } = useProviderStep(
    gatewayId,
    onBusyChange,
  );

  return (
    <>
      <div className="mx-auto grid w-full max-w-3xl gap-8">
        <header className="grid justify-items-center gap-2 text-center">
          <h1 className="text-3xl font-medium tracking-tight text-balance">Bring your own model</h1>
          <p className="text-sm text-muted">
            Connect an account to power your agent. You can change it anytime.
          </p>
        </header>
        <div className="grid items-start gap-2.5 sm:grid-cols-2">
          {providerChoices.map((choice) => {
            const accounts = providers.filter((account) => account.provider === choice.id);
            return (
              <ProviderCard
                key={choice.id}
                choice={choice}
                accounts={accounts}
                disabled={locked}
                onConnect={() => connect(choice)}
                onActivate={activate}
              />
            );
          })}
        </div>
        {error ? (
          <p role="alert" className="text-center text-sm text-bad">
            {error.message}
          </p>
        ) : null}
      </div>
      {provider ? (
        <ProviderConnectDialog
          key={provider.id}
          open={open}
          provider={provider}
          gatewayId={gatewayId}
          anotherAccount={providers.some((account) => account.provider === provider.id)}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}
