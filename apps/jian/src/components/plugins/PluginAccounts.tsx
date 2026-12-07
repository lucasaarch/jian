import type { ConnectorAccountView } from '@jian/protocol';
import { Pencil, Unplug } from 'lucide-react';
import { useState } from 'react';
import { ActionMenu } from '../ActionMenu';
import { GroupedRow, GroupedRows } from '../GroupedRows';
import { RenameDialog } from '../RenameDialog';

/** What a suspended account means, said the same way wherever it shows. */
export const suspendedLine = (plugin: string) =>
  `Suspended on ${plugin}: agents do not get its tools until it is resumed there.`;

/**
 * What a plugin is connected as: one line for each account, since a plugin connected in the
 * browser may be connected once for each place its service lets it in.
 */
export function PluginAccounts({
  plugin,
  accounts,
  onDisconnect,
  onRename,
  renaming,
}: {
  plugin: string;
  accounts: ConnectorAccountView[];
  onDisconnect: (account: ConnectorAccountView) => void;
  onRename: (account: ConnectorAccountView, name: string) => Promise<void>;
  renaming: boolean;
}) {
  const [chosen, setChosen] = useState<ConnectorAccountView | null>(null);

  return (
    <div className="grid grid-cols-1 gap-2">
      <GroupedRows as="ul" aria-label="Connected accounts list">
        {accounts.map((account) => (
          <GroupedRow as="li" key={account.id} className="group">
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{account.name}</span>
            {account.state === 'suspended' ? (
              <span className="min-w-0 truncate text-xs text-bad">{suspendedLine(plugin)}</span>
            ) : null}
            <div className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <ActionMenu
                label={`More actions for ${account.name}`}
                actions={[
                  {
                    label: 'Rename',
                    icon: Pencil,
                    onSelect: () => setChosen(account),
                  },
                  {
                    label: 'Disconnect',
                    icon: Unplug,
                    danger: true,
                    onSelect: () => onDisconnect(account),
                  },
                ]}
              />
            </div>
          </GroupedRow>
        ))}
      </GroupedRows>
      <RenameDialog
        open={chosen !== null}
        title="Rename account"
        name={chosen?.name ?? ''}
        maxLength={80}
        busy={renaming}
        onOpenChange={(open) => {
          if (!open) setChosen(null);
        }}
        onRename={(name) => {
          if (!chosen) return;
          void onRename(chosen, name)
            .then(() => setChosen(null))
            .catch(() => {});
        }}
      />
    </div>
  );
}
