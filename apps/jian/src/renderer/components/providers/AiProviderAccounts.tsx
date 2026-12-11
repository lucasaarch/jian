import type { ListProvidersResponse } from '@jian/protocol';
import { useProviderStep } from '../../hooks/providers/useProviderStep';
import { providerChoices } from '../../lib/providers/catalog';
import { ProviderCard } from './ProviderCard';
import { ProviderConnectDialog } from './ProviderConnectDialog';

export function AiProviderAccounts({
  gatewayId,
  providers,
  onBusyChange,
  loading = false,
}: {
  gatewayId: string;
  providers: ListProvidersResponse;
  onBusyChange?: (busy: boolean) => void;
  loading?: boolean;
}) {
  const { dialog, locked, error, activate, connect } = useProviderStep(gatewayId, onBusyChange);

  const provider = dialog.selection;

  return (
    <>
      <div className="grid gap-3">
        <div aria-busy={loading} className="grid items-start gap-2.5 sm:grid-cols-2">
          {providerChoices.map((choice) => {
            const accounts = providers.filter((account) => account.provider === choice.id);
            return (
              <ProviderCard
                key={choice.id}
                choice={choice}
                accounts={accounts}
                disabled={locked || loading}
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
          open={dialog.open}
          provider={provider}
          gatewayId={gatewayId}
          anotherAccount={providers.some((account) => account.provider === provider.id)}
          onOpenChange={(open) => {
            if (!open) dialog.close();
          }}
          onExitComplete={dialog.onExitComplete}
        />
      ) : null}
    </>
  );
}
