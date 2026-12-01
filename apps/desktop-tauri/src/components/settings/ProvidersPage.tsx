import type { ProviderAccountSummary, UsageWindow } from '@jian/protocol';
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useGatewayMutations, useGatewaySetup } from '../../hooks/useGatewayApi';
import { useProviderUsage, useRenameProvider, useRevokeProvider } from '../../hooks/useSettings';
import { useAccountModels } from '../../hooks/useThreads';
import { sentence, when } from '../../lib/format';
import { openChatGptAuthorization } from '../../platform/openExternalUrl';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { ProviderConnectDialog } from '../creation/ProviderConnectDialog';
import {
  accountName,
  isNamed,
  type ProviderChoice,
  ProviderMark,
  providerChoices,
  signsInWith,
} from '../creation/providerCatalog';
import { Page } from '../Page';
import { RenameDialog } from '../RenameDialog';
import { Group, Row } from './parts';

/** The accounts that answer for the agents. Of each vendor one is in use. */
export function ProvidersPage({ gatewayUrl }: { gatewayUrl: string }) {
  const providers = useGatewaySetup(gatewayUrl, true).data?.providers ?? [];
  const models = useAccountModels(gatewayUrl);
  const mutations = useGatewayMutations(gatewayUrl);
  const revoke = useRevokeProvider(gatewayUrl);
  const [connecting, setConnecting] = useState<ProviderChoice | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const rename = useRenameProvider(gatewayUrl);
  // The account stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<ProviderAccountSummary | null>(null);
  const [asking, setAsking] = useState<'name' | 'remove' | null>(null);
  const ask = (account: ProviderAccountSummary, what: 'name' | 'remove') => {
    setChosen(account);
    setAsking(what);
  };
  const connect = (choice: ProviderChoice) => {
    setConnecting(choice);
    setConnectOpen(true);
  };
  const used = providerChoices.filter(({ id }) => providers.some((one) => one.provider === id));
  const unused = providerChoices.filter((choice) => !used.includes(choice));

  return (
    <Page
      title="Providers"
      intro="The accounts your agents answer with. Of each provider, one is in use at a time."
    >
      {used.map((choice) => (
        <Group key={choice.id} title={choice.name}>
          {providers
            .filter(({ provider }) => provider === choice.id)
            .map((account) => (
              <Account
                key={account.id}
                gatewayUrl={gatewayUrl}
                account={account}
                error={models?.find(({ accountId }) => accountId === account.id)?.error ?? null}
                onUse={() =>
                  mutations.activateProvider(account.id).catch((error: unknown) => {
                    toast.error(messageOf(error));
                  })
                }
                onRename={() => ask(account, 'name')}
                onRemove={() => ask(account, 'remove')}
              />
            ))}
          <button
            type="button"
            onClick={() => connect(choice)}
            className="flex h-11 items-center gap-4 px-5 text-left text-[13px] text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <span className="grid w-6 shrink-0 place-items-center">
              <Plus size={15} aria-hidden="true" />
            </span>
            Add another account<span className="sr-only"> of {choice.name}</span>
          </button>
        </Group>
      ))}
      {unused.length > 0 ? (
        <Group title="Connect a provider">
          {unused.map((choice) => (
            <button
              key={choice.id}
              type="button"
              onClick={() => connect(choice)}
              className="flex h-14 items-center gap-4 px-5 text-left text-sm transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              <Mark kind={choice.id} />
              <span className="min-w-0 flex-1 truncate">{choice.name}</span>
              <Plus size={15} aria-hidden="true" className="text-muted" />
            </button>
          ))}
        </Group>
      ) : null}
      <ProviderConnectDialog
        open={connectOpen}
        provider={connecting}
        gatewayUrl={gatewayUrl}
        anotherAccount={providers.some(({ provider }) => provider === connecting?.id)}
        onOpenChange={setConnectOpen}
        onSaveProvider={mutations.saveProvider}
        onStartCodexDeviceLogin={mutations.startCodexDeviceLogin}
        onOpenAuthorizationUrl={openChatGptAuthorization}
        onProviderActivated={() => setConnectOpen(false)}
      />
      <RenameDialog
        open={asking === 'name'}
        title="Rename account"
        name={chosen && isNamed(chosen) ? chosen.label : ''}
        placeholder={chosen ? accountName(chosen) : undefined}
        maxLength={60}
        busy={rename.isPending}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        onRename={(label) => {
          if (chosen) rename.mutate({ id: chosen.id, label }, { onSuccess: () => setAsking(null) });
        }}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Remove ${chosen ? accountName(chosen) : ''}?`}
        text="Its key is deleted from the gateway. Agents that answer with it use another account of the same provider, or need another model if there is none."
        action="Remove"
        busy={revoke.isPending}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        onConfirm={() => {
          if (chosen) revoke.mutate(chosen.id, { onSuccess: () => setAsking(null) });
        }}
      />
    </Page>
  );
}

const Mark = ({ kind }: { kind: string }) => (
  <span className="grid size-6 shrink-0 place-items-center *:max-h-full *:max-w-full">
    <ProviderMark kind={kind} />
  </span>
);

function Account({
  gatewayUrl,
  account,
  error,
  onUse,
  onRename,
  onRemove,
}: {
  gatewayUrl: string;
  account: ProviderAccountSummary;
  /** Why the provider would not say which models there are. */
  error: string | null;
  onUse: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const { id, provider, mode, active, needsLogin, baseUrl } = account;
  const name = accountName(account);
  const about = [isNamed(account) ? signsInWith(mode) : null, baseUrl].filter(Boolean).join(', ');
  const usage = useProviderUsage(
    gatewayUrl,
    id,
    active && provider === 'anthropic' && mode === 'subscription',
  );

  return (
    <Row
      icon={<Mark kind={provider} />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{name}</span>
          {active ? (
            <span className="shrink-0 rounded-full bg-good/15 px-2 py-0.5 text-[11px] text-good">
              In use
            </span>
          ) : null}
        </span>
      }
      note={
        <>
          {about ? <p>{about}</p> : null}
          {needsLogin ? (
            <p className="text-bad">Sign in again: add the account once more.</p>
          ) : null}
          {active && error ? <p className="text-bad">{sentence(error)}</p> : null}
          {usage?.fiveHour ? <Window name="5 hours" window={usage.fiveHour} /> : null}
          {usage?.weekly ? <Window name="Week" window={usage.weekly} /> : null}
        </>
      }
    >
      {/* Its dots under the plus of the list below. */}
      <div className="-mr-2">
        <ActionMenu
          label={`More about ${name}`}
          actions={[
            ...(active ? [] : [{ label: 'Use', icon: Check, onSelect: onUse }]),
            { label: 'Rename', icon: Pencil, onSelect: onRename },
            { label: 'Remove', icon: Trash2, danger: true, onSelect: onRemove },
          ]}
        />
      </div>
    </Row>
  );
}

const Window = ({ name, window }: { name: string; window: UsageWindow }) => (
  <p className="tabular-nums">
    {name}: {Math.round(window.usedPercent)}% used
    {window.resetsAt ? `, until ${when(new Date(window.resetsAt * 1000).toISOString())}` : ''}
  </p>
);
