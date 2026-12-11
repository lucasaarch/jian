import { useQuery } from '@tanstack/react-query';
import type { GatewayConnection } from '../../../shared/desktop';
import { providersQuery } from '../../queries/providers';
import { GatewaySettingsPage } from '../settings/GatewaySettingsPage';
import { Button } from '../ui/Button';
import { ManageAiProviders } from './ManageAiProviders';
import { WebSearchSettings } from './WebSearchSettings';

export function ProvidersSettings({ gateways }: { gateways: readonly GatewayConnection[] }) {
  return (
    <GatewaySettingsPage title="Providers" gateways={gateways}>
      {(gateway) => (
        <>
          <section aria-labelledby="ai-providers-heading" className="grid gap-3">
            <h2 id="ai-providers-heading" className="text-sm font-semibold">
              AI Providers
            </h2>
            <AiProviderSettings gatewayId={gateway.id} />
          </section>
          <section aria-labelledby="tool-providers-heading" className="grid gap-3">
            <h2 id="tool-providers-heading" className="text-sm font-semibold">
              Tool Providers
            </h2>
            <WebSearchSettings gatewayId={gateway.id} />
          </section>
        </>
      )}
    </GatewaySettingsPage>
  );
}

function AiProviderSettings({ gatewayId }: { gatewayId: string }) {
  const { data, isPending, error, refetch } = useQuery(providersQuery(gatewayId));
  return (
    <>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>{error.message}</p>
          <Button type="button" size="field" variant="ghost" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <ManageAiProviders gatewayId={gatewayId} providers={data ?? []} loading={isPending} />
    </>
  );
}
