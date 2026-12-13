import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { localMcpApi, type OfficialPlugin, officialPluginsApi } from '../../api/local-mcp';
import atlassian from '../../assets/plugin-logos/atlassian.svg';
import github from '../../assets/plugin-logos/github.svg';
import linear from '../../assets/plugin-logos/linear.svg';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { InputField } from '../ui/InputField';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';

import { CatalogGrid } from './CatalogGrid';

const logos = { github, linear, atlassian };

export function OfficialPlugins() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<OfficialPlugin>();
  const [remove, setRemove] = useState<string>();
  const [search, setSearch] = useState('');
  const plugins = useQuery({
    queryKey: ['official-plugins'],
    queryFn: ({ signal }) => officialPluginsApi.list(signal),
  });
  const accountsKey = ['local-mcp-servers'] as const;
  const accounts = useQuery({
    queryKey: accountsKey,
    queryFn: ({ signal }) => localMcpApi.list(signal),
  });
  const disconnect = useMutation({
    mutationFn: localMcpApi.disconnect,
    onSuccess: async () => {
      setRemove(undefined);
      await qc.invalidateQueries({ queryKey: accountsKey });
    },
  });

  if (selected) {
    return (
      <>
        <Page
          title={selected.name}
          intro={selected.description}
          breadcrumb
          outer={{ label: 'Official plugins', onGo: () => setSelected(undefined) }}
        >
          {accounts.data
            ?.filter(({ officialPlugin }) => officialPlugin === selected.id)
            .map(({ name }) => (
              <Card key={name} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{name}</p>
                  <p className="text-sm text-muted">Configured</p>
                </div>
                <Button
                  type="button"
                  size="field"
                  onClick={() => {
                    disconnect.reset();
                    setRemove(name);
                  }}
                >
                  Disconnect
                </Button>
              </Card>
            ))}
          <ConnectOfficialPlugin
            plugin={selected}
            onConnected={() => qc.invalidateQueries({ queryKey: accountsKey })}
          />
        </Page>
        <DeleteConfirmationDialog
          name={remove ?? ''}
          open={!!remove}
          onOpenChange={(open) => {
            if (!open) setRemove(undefined);
          }}
          title="Disconnect account"
          action="Disconnect"
          busy={disconnect.isPending}
          error={disconnect.error?.message}
          onConfirm={() => {
            if (remove) disconnect.mutate(remove);
          }}
        >
          This removes the connection and its saved credential.
        </DeleteConfirmationDialog>
      </>
    );
  }

  const needle = search.toLowerCase().trim();
  const matching =
    plugins.data?.filter(({ name, description, category }) =>
      `${name} ${description} ${category}`.toLowerCase().includes(needle),
    ) ?? [];
  const failure = plugins.error ?? accounts.error;
  return (
    <Page
      title="Plugins"
      intro="Connect first-party services to the local Jian gateway."
      toolbar={<SearchField label="Search official plugins" value={search} onChange={setSearch} />}
    >
      {plugins.isPending || accounts.isPending ? (
        <p role="status" className="text-sm text-muted">
          Loading plugins…
        </p>
      ) : null}
      {failure ? (
        <Card role="alert">
          <p>{failure.message}</p>
          <Button
            type="button"
            onClick={() => {
              void plugins.refetch();
              void accounts.refetch();
            }}
          >
            Retry
          </Button>
        </Card>
      ) : null}
      {plugins.isSuccess && !matching.length ? (
        <p className="text-sm text-muted">No matching plugins.</p>
      ) : null}
      {[...new Set(matching.map(({ category }) => category))].sort().map((category) => (
        <section key={category} className="grid gap-2">
          <h2 className="text-sm font-medium">{category}</h2>
          <CatalogGrid>
            {matching
              .filter((plugin) => plugin.category === category)
              .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
              .map((plugin) => {
                const logo = logos[plugin.id];
                const count =
                  accounts.data?.filter(({ officialPlugin }) => officialPlugin === plugin.id)
                    .length ?? 0;
                return (
                  <Card key={plugin.id} padding="none">
                    <button
                      type="button"
                      onClick={() => setSelected(plugin)}
                      className="flex h-full w-full min-w-0 items-start gap-3 rounded-control p-3 text-left hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      {logo ? (
                        <img src={logo} alt="" className="h-7 w-7 shrink-0" />
                      ) : (
                        <Plug size={18} aria-hidden="true" />
                      )}
                      <span className="min-w-0 grow">
                        <span className="block font-medium">{plugin.name}</span>
                        <span className="block text-sm text-muted">{plugin.description}</span>
                      </span>
                      {count ? (
                        <span className="shrink-0 text-xs text-muted">{count} configured</span>
                      ) : null}
                    </button>
                  </Card>
                );
              })}
          </CatalogGrid>
        </section>
      ))}
    </Page>
  );
}

function ConnectOfficialPlugin({
  plugin,
  onConnected,
}: {
  plugin: OfficialPlugin;
  onConnected: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    setError(undefined);
    setSaved(false);
    setPending(true);
    try {
      await officialPluginsApi.connect(plugin.id, {
        name: String(form.get('name')).trim() || undefined,
        bearerToken: String(form.get('token')).trim(),
      });
      element.reset();
      setSaved(true);
      await onConnected();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not configure the connector.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <form className="grid gap-3" onSubmit={submit}>
        <h2 className="font-medium">Connect an account</h2>
        <p className="text-sm text-muted">
          Use a credential limited to the resources and actions you want agents to access.
        </p>
        <fieldset disabled={pending} className="grid gap-3">
          <InputField
            label="Account name (optional)"
            name="name"
            maxLength={32}
            pattern="[a-z][a-z0-9_\\-]{0,31}"
            placeholder={plugin.id}
          />
          <InputField
            label={plugin.tokenLabel}
            name="token"
            type="password"
            autoComplete="off"
            required
            minLength={8}
            maxLength={4096}
          />
        </fieldset>
        <a
          className="text-sm text-accent underline"
          href={plugin.documentation}
          target="_blank"
          rel="noreferrer"
        >
          Credential setup
        </a>
        {error ? (
          <p role="alert" className="text-sm text-bad-ink">
            {error}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-sm text-muted">
            Account saved. Jian checks its tools when an agent uses them.
          </p>
        ) : null}
        <Button type="submit" variant="primary" disabled={pending}>
          Connect
        </Button>
      </form>
    </Card>
  );
}
