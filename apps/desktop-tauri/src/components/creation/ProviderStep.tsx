import type {
  CodexDeviceLoginStarted,
  CreateProviderRequest,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import { Check, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../Button';
import { Card } from '../Card';
import { ProviderConnectDialog } from './ProviderConnectDialog';
import { accountName, type ProviderChoice, ProviderMark, providerChoices } from './providerCatalog';

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : fallback;
}

export interface ProviderStepProps {
  gatewayUrl: string;
  providers: ProviderAccountSummary[];
  onSaveProvider: (request: CreateProviderRequest) => Promise<ProviderAccountSummary>;
  onActivateProvider: (providerId: string) => Promise<ProviderAccountSummary>;
  onStartCodexDeviceLogin: (request: StartCodexDeviceLogin) => Promise<CodexDeviceLoginStarted>;
  onOpenAuthorizationUrl: (url: string) => Promise<void>;
  onProviderActivated: (provider: ProviderAccountSummary) => void;
}

export function ProviderStep({
  gatewayUrl,
  providers,
  onSaveProvider,
  onActivateProvider,
  onStartCodexDeviceLogin,
  onOpenAuthorizationUrl,
  onProviderActivated,
}: ProviderStepProps) {
  const [selectedProvider, setSelectedProvider] = useState<ProviderChoice | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const activateExisting = async (providerId: string) => {
    setBusy(true);
    try {
      onProviderActivated(await onActivateProvider(providerId));
    } catch (failure) {
      toast.error(messageOf(failure, 'The provider could not be activated.'));
    } finally {
      setBusy(false);
    }
  };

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
            const accounts = providers.filter((provider) => provider.provider === choice.id);
            const active = accounts.some((account) => account.active);
            const inactive = accounts.filter((account) => !account.active);
            return (
              <Card as="article" key={choice.id} padding="none" className="overflow-hidden">
                <button
                  type="button"
                  disabled={busy}
                  className="group flex h-15 w-full items-center gap-3 px-4 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:bg-glass-press disabled:cursor-not-allowed disabled:opacity-45"
                  onClick={() => {
                    setSelectedProvider(choice);
                    setConnectDialogOpen(true);
                  }}
                >
                  <span className="grid size-7 shrink-0 place-items-center text-ink">
                    <ProviderMark kind={choice.id} />
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-medium">
                      <span className="sr-only">Connect </span>
                      {choice.name}
                    </span>
                    {accounts.length > 0 ? (
                      <span className="text-xs text-muted">
                        {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}
                        {active ? <span className="sr-only">, connected</span> : null}
                      </span>
                    ) : null}
                  </span>
                  {active ? (
                    <Check size={16} className="shrink-0 text-good" aria-hidden="true" />
                  ) : null}
                  <Plus
                    size={16}
                    className="shrink-0 text-muted transition-colors group-hover:text-ink"
                    aria-hidden="true"
                  />
                </button>
                {inactive.map((account) => (
                  <div
                    key={account.id}
                    className="flex items-center justify-between gap-3 border-t border-glass-edge py-1 pr-1.5 pl-14"
                  >
                    <span className="min-w-0 truncate text-xs text-muted">
                      {accountName(account)}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void activateExisting(account.id)}
                    >
                      Use this<span className="sr-only"> account, {accountName(account)}</span>
                    </Button>
                  </div>
                ))}
              </Card>
            );
          })}
        </div>
      </div>
      <ProviderConnectDialog
        open={connectDialogOpen}
        provider={selectedProvider}
        gatewayUrl={gatewayUrl}
        anotherAccount={
          selectedProvider ? providers.some((item) => item.provider === selectedProvider.id) : false
        }
        onOpenChange={setConnectDialogOpen}
        onSaveProvider={onSaveProvider}
        onStartCodexDeviceLogin={onStartCodexDeviceLogin}
        onOpenAuthorizationUrl={onOpenAuthorizationUrl}
        onProviderActivated={onProviderActivated}
      />
    </>
  );
}
