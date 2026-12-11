import type { ListProvidersResponse } from '@jian/protocol';
import { AiProviderAccounts } from './AiProviderAccounts';

export function ProviderStep({
  gatewayId,
  providers,
  onBusyChange,
}: {
  gatewayId: string;
  providers: ListProvidersResponse;
  onBusyChange: (busy: boolean) => void;
}) {
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-8">
      <header className="grid justify-items-center gap-2 text-center">
        <h1 className="text-3xl font-medium tracking-tight text-balance">Bring your own model</h1>
        <p className="text-sm text-muted">
          Connect an account to power your agent. You can change it anytime.
        </p>
      </header>
      <AiProviderAccounts gatewayId={gatewayId} providers={providers} onBusyChange={onBusyChange} />
    </div>
  );
}
