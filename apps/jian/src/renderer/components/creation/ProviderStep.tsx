import type { ListProvidersResponse } from '@jian/protocol';
import { useMutation } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { activateProviderMutation } from '../../queries/providers';
import { Button } from '../Button';
import { Card } from '../Card';
import { ProviderConnectDialog } from './ProviderConnectDialog';
import { accountName, type ProviderChoice, ProviderMark, providerChoices } from './providerCatalog';

export function ProviderStep({
  gatewayId,
  providers,
  onBusyChange,
}: {
  gatewayId: string;
  providers: ListProvidersResponse;
  onBusyChange: (busy: boolean) => void;
}) {
  const [provider, setProvider] = useState<ProviderChoice | null>(null);
  const [open, setOpen] = useState(false);
  const activation = useMutation(activateProviderMutation(gatewayId));
  const locked = open || activation.isPending;

  useEffect(() => {
    onBusyChange(locked);
    return () => onBusyChange(false);
  }, [locked, onBusyChange]);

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
                onConnect={() => {
                  activation.reset();
                  setProvider(choice);
                  setOpen(true);
                }}
                onActivate={(id) => activation.mutate(id)}
              />
            );
          })}
        </div>
        {activation.error ? (
          <p role="alert" className="text-center text-sm text-bad">
            {activation.error.message}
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

function ProviderCard({
  choice,
  accounts,
  disabled,
  onConnect,
  onActivate,
}: {
  choice: ProviderChoice;
  accounts: ListProvidersResponse;
  disabled: boolean;
  onConnect: () => void;
  onActivate: (accountId: string) => void;
}) {
  const active = accounts.some((account) => account.active);

  return (
    <Card as="article" padding="none" className="overflow-hidden">
      <button
        type="button"
        disabled={disabled}
        className="group flex h-15 w-full items-center gap-3 px-4 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:bg-glass-press disabled:cursor-not-allowed disabled:opacity-45"
        onClick={onConnect}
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
        {active ? <Check size={16} className="shrink-0 text-good" aria-hidden="true" /> : null}
        <Plus
          size={16}
          className="shrink-0 text-muted transition-colors group-hover:text-ink"
          aria-hidden="true"
        />
      </button>
      {accounts
        .filter((account) => !account.active)
        .map((account) => (
          <div
            key={account.id}
            className="flex items-center justify-between gap-3 border-t border-glass-edge py-1 pr-1.5 pl-14"
          >
            <span className="min-w-0 truncate text-xs text-muted">
              {accountName(choice, account)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => onActivate(account.id)}
            >
              Use this<span className="sr-only"> account, {accountName(choice, account)}</span>
            </Button>
          </div>
        ))}
    </Card>
  );
}
