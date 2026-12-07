import type { ConnectorAccountView } from '@jian/protocol';
import { Button } from '../Button';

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
}: {
  plugin: string;
  accounts: ConnectorAccountView[];
  onDisconnect: (account: ConnectorAccountView) => void;
}) {
  return (
    <section aria-label="Connected as" className="grid grid-cols-1 gap-2">
      <ul className="grid grid-cols-1 divide-y divide-glass-edge rounded-lg bg-ink/5">
        {accounts.map((account) => (
          <li key={account.id} className="flex items-center gap-3 px-3 py-2.5">
            <span className="grid min-w-0 flex-1 gap-0.5 text-xs leading-relaxed">
              <span className="text-muted">
                Connected as <span className="text-ink">{account.name}</span>.
              </span>
              {account.state === 'suspended' ? (
                <span className="text-bad">{suspendedLine(plugin)}</span>
              ) : null}
            </span>
            <Button type="button" size="sm" onClick={() => onDisconnect(account)}>
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-xs leading-relaxed text-muted">
        Every agent has its tools; no agent switches it off.
      </p>
    </section>
  );
}
