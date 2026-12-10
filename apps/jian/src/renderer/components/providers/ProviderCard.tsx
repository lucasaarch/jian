import type { ListProvidersResponse } from '@jian/protocol';
import { Check, Plus } from 'lucide-react';
import { accountName, type ProviderChoice } from '../../lib/providers/catalog';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { ProviderMark } from './ProviderMark';

export function ProviderCard({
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
