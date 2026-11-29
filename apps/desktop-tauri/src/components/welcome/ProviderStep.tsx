import type {
  CodexDeviceLoginStarted,
  CreateProviderRequest,
  ProviderAccountSummary,
  StartCodexDeviceLogin,
} from '@jian/protocol';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../Button';
import { Card } from '../Card';
import { ProviderConnectDialog } from './ProviderConnectDialog';
import { type ProviderChoice, ProviderMark, providerChoices } from './providerCatalog';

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
  const [error, setError] = useState('');

  const activateExisting = async (providerId: string) => {
    setBusy(true);
    setError('');
    try {
      onProviderActivated(await onActivateProvider(providerId));
    } catch (failure) {
      setError(messageOf(failure, 'The provider could not be activated.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mx-auto grid w-full max-w-3xl gap-4">
        <div className="grid grid-cols-2 gap-3">
          {providerChoices.map((choice) => {
            const accounts = providers.filter((provider) => provider.provider === choice.id);
            return (
              <Card as="article" key={choice.id} className="grid gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-11 shrink-0 place-items-center text-ink">
                    <ProviderMark kind={choice.id} />
                  </span>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium">{choice.name}</h3>
                  </div>
                </div>

                <div
                  className={`flex min-w-0 flex-wrap items-center gap-2 ${accounts.length > 0 ? 'justify-between pt-3' : 'justify-end'}`}
                >
                  {accounts.length > 0 ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
                      {accounts.some((account) => account.active) ? (
                        <Check size={14} className="shrink-0 text-good" aria-hidden="true" />
                      ) : null}
                      <span>
                        {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}
                      </span>
                    </span>
                  ) : null}
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    {accounts
                      .filter((account) => !account.active)
                      .map((account) => (
                        <Button
                          key={account.id}
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void activateExisting(account.id)}
                        >
                          Use this
                        </Button>
                      ))}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setError('');
                        setSelectedProvider(choice);
                        setConnectDialogOpen(true);
                      }}
                    >
                      Connect
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <p className="text-center text-xs text-muted">You can change providers later.</p>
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
