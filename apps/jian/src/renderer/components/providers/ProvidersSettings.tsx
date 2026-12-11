import { useQuery } from '@tanstack/react-query';
import type { GatewayConnection } from '../../../shared/desktop';
import { imageOnlyProviderChoices, type ProviderChoice } from '../../lib/providers/catalog';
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
            <ProviderAccountSettings gatewayId={gateway.id} />
          </section>
          <section aria-labelledby="tool-providers-heading" className="grid gap-4">
            <h2 id="tool-providers-heading" className="text-sm font-semibold">
              Tool Providers
            </h2>
            <section aria-labelledby="search-providers-heading" className="grid gap-2.5">
              <h3 id="search-providers-heading" className="text-xs font-medium text-muted">
                Search
              </h3>
              <WebSearchSettings gatewayId={gateway.id} />
            </section>
            <section aria-labelledby="image-providers-heading" className="grid gap-2.5">
              <h3 id="image-providers-heading" className="text-xs font-medium text-muted">
                Image Generation
              </h3>
              <ProviderAccountSettings gatewayId={gateway.id} choices={imageOnlyProviderChoices} />
            </section>
          </section>
        </>
      )}
    </GatewaySettingsPage>
  );
}

function ProviderAccountSettings({
  gatewayId,
  choices,
}: {
  gatewayId: string;
  choices?: readonly ProviderChoice[];
}) {
  const { data, isPending, error, refetch } = useQuery(providersQuery(gatewayId));
  return (
    <>
      {error && !choices ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
          <p>{error.message}</p>
          <Button type="button" size="field" variant="ghost" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <ManageAiProviders
        gatewayId={gatewayId}
        providers={data ?? []}
        loading={isPending}
        choices={choices}
      />
    </>
  );
}
