import type { ListProvidersResponse } from '@jian/protocol';
import { useMutation } from '@tanstack/react-query';
import { Check, Pencil, Plug, Unplug } from 'lucide-react';
import { useOverlaySelection } from '../../hooks/useOverlaySelection';
import {
  type ProviderAccount,
  type ProviderChoice,
  providerChoices,
} from '../../lib/providers/catalog';
import { activateProviderMutation, revokeProviderMutation } from '../../queries/providers';
import { Button } from '../ui/Button';
import { DisconnectProviderDialog } from './DisconnectProviderDialog';
import { ProviderAccountNameDialog } from './ProviderAccountNameDialog';
import { ProviderConnectDialog } from './ProviderConnectDialog';
import { ProviderMark } from './ProviderMark';
import { ProviderAccountRow, ProviderSettingsCard } from './ProviderSettingsCard';

type Dialog =
  | { kind: 'connect'; choice: ProviderChoice; account?: ProviderAccount; anotherAccount: boolean }
  | { kind: 'rename' | 'disconnect'; account: ProviderAccount };

export function ManageAiProviders({
  gatewayId,
  providers,
  loading,
  choices = providerChoices,
}: {
  gatewayId: string;
  providers: ListProvidersResponse;
  loading: boolean;
  choices?: readonly ProviderChoice[];
}) {
  const { selection: dialog, open, show, close, onExitComplete } = useOverlaySelection<Dialog>();
  const activate = useMutation(activateProviderMutation(gatewayId));
  const revoke = useMutation(revokeProviderMutation(gatewayId));
  const busy = loading || activate.isPending || revoke.isPending;

  return (
    <div aria-busy={loading} className="grid gap-2.5">
      {choices.map((choice) => {
        const accounts = providers.filter(({ provider }) => provider === choice.id);
        return (
          <ProviderSettingsCard
            key={choice.id}
            name={choice.name}
            icon={<ProviderMark kind={choice.id} />}
            action={
              <Button
                type="button"
                size="field"
                aria-label={`Connect ${choice.name}`}
                disabled={busy}
                onClick={() =>
                  show({ kind: 'connect', choice, anotherAccount: accounts.length > 0 })
                }
              >
                Connect
              </Button>
            }
          >
            {accounts.map((account) => (
              <ProviderAccountRow
                key={account.id}
                name={account.label}
                detail={[
                  account.mode === 'api' ? 'API key' : 'Subscription',
                  account.active ? 'Active' : 'Inactive',
                  account.baseUrl,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                disabled={busy}
                actions={[
                  ...(!account.active
                    ? [{ label: 'Activate', icon: Check, run: () => activate.mutate(account.id) }]
                    : []),
                  {
                    label: 'Rename…',
                    icon: Pencil,
                    run: () => show({ kind: 'rename', account }),
                  },
                  {
                    label: 'Reconnect…',
                    icon: Plug,
                    run: () => show({ kind: 'connect', choice, account, anotherAccount: true }),
                  },
                  {
                    label: 'Disconnect…',
                    icon: Unplug,
                    danger: true,
                    run: () => {
                      revoke.reset();
                      show({ kind: 'disconnect', account });
                    },
                  },
                ]}
              />
            ))}
          </ProviderSettingsCard>
        );
      })}
      {activate.error ? (
        <p role="alert" className="text-sm text-bad">
          {activate.error.message}
        </p>
      ) : null}
      {dialog?.kind === 'connect' ? (
        <ProviderConnectDialog
          open={open}
          onExitComplete={onExitComplete}
          provider={dialog.choice}
          account={dialog.account}
          anotherAccount={dialog.anotherAccount}
          gatewayId={gatewayId}
          onOpenChange={(open) => {
            if (!open) close();
          }}
        />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <ProviderAccountNameDialog
          gatewayId={gatewayId}
          account={dialog.account}
          open={open}
          close={close}
          onExitComplete={onExitComplete}
        />
      ) : null}
      {dialog?.kind === 'disconnect' ? (
        <DisconnectProviderDialog
          name={dialog.account.label}
          open={open}
          onExitComplete={onExitComplete}
          busy={revoke.isPending}
          error={revoke.error?.message}
          close={close}
          confirm={() => revoke.mutate(dialog.account.id, { onSuccess: close })}
        />
      ) : null}
    </div>
  );
}
