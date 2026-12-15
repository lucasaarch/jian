import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type CloudAccount, type CloudPlugin, cloudPluginsApi } from '../../api/jian-cloud';
import { cloudAccountsQuery } from '../../queries/cloud-plugins';
import { resetProjectRepositories } from '../../queries/project-repositories';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';

function accountName(account: CloudAccount) {
  return 'login' in account ? account.login : (account.workspaceName ?? account.workspaceId);
}

export function CloudPluginAccounts({
  gatewayId,
  plugin,
}: {
  gatewayId: string;
  plugin: CloudPlugin;
}) {
  const client = useQueryClient();
  const query = cloudAccountsQuery(gatewayId, plugin);
  const accounts = useQuery(query);
  const [removing, setRemoving] = useState<CloudAccount>();
  const disconnect = useMutation({
    mutationFn: (id: string) => cloudPluginsApi.disconnect(gatewayId, plugin, id),
    onSuccess: async () => {
      setRemoving(undefined);
      await Promise.all([
        client.invalidateQueries({ queryKey: query.queryKey }),
        ...(plugin === 'github' ? [resetProjectRepositories(client, gatewayId)] : []),
      ]);
    },
  });
  if (accounts.isError)
    return (
      <p role="alert" className="text-sm text-bad-ink">
        {accounts.error.message}
      </p>
    );
  if (!accounts.data?.length) return null;
  return (
    <section aria-label="Jian Cloud accounts" className="grid gap-2">
      <h2 className="text-sm font-medium">
        Jian Cloud accounts <span className="text-muted">({accounts.data.length})</span>
      </h2>
      {accounts.data.map((account) => (
        <Card key={account.id} className="flex items-center justify-between gap-2">
          <p className="min-w-0 truncate font-medium">{accountName(account)}</p>
          <Button
            type="button"
            size="field"
            onClick={() => {
              disconnect.reset();
              setRemoving(account);
            }}
          >
            Disconnect
          </Button>
        </Card>
      ))}
      <DeleteConfirmationDialog
        name={removing ? accountName(removing) : ''}
        title="Disconnect account"
        action="Disconnect"
        open={!!removing}
        busy={disconnect.isPending}
        error={disconnect.error?.message}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
        onConfirm={() => {
          if (removing) disconnect.mutate(removing.id);
        }}
      >
        This unlinks the account from this gateway.
      </DeleteConfirmationDialog>
    </section>
  );
}
