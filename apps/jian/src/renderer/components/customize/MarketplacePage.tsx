import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Package } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { type MarketplaceCatalog, marketplaceApi } from '../../api/marketplace';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { InputField } from '../ui/InputField';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import { CatalogGrid } from './CatalogGrid';
import { MarketplaceInstallPanel } from './MarketplaceInstallPanel';

export function MarketplacePage({ gateways }: { gateways: readonly GatewayConnection[] }) {
  const [selected, setSelected] = useState(
    () => gateways.find(({ id }) => id === LOCAL_GATEWAY_ID)?.id ?? gateways[0]?.id,
  );
  const gateway =
    gateways.find(({ id }) => id === selected) ??
    (selected === undefined && gateways.length === 1 ? gateways[0] : undefined);
  return (
    <MarketplaceCatalogPage
      key={gateway?.id ?? 'none'}
      gatewayId={gateway?.id}
      gatewayPicker={
        gateways.length > 1 || (!gateway && gateways.length) ? (
          <Select
            label="Workspace gateway"
            value={gateway?.id ?? null}
            options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={setSelected}
          />
        ) : null
      }
    />
  );
}

function MarketplaceCatalogPage({
  gatewayId,
  gatewayPicker,
}: {
  gatewayId?: string;
  gatewayPicker: React.ReactNode;
}) {
  const [repository, setRepository] = useState('');
  const [active, setActive] = useState<MarketplaceCatalog>();
  const [search, setSearch] = useState('');
  const [plugin, setPlugin] = useState<string>();
  const qc = useQueryClient();
  const catalog = useMutation({
    mutationFn: (value: string) => {
      if (!gatewayId) throw new Error('Choose a gateway first.');
      return marketplaceApi.catalog(gatewayId, value);
    },
    onSuccess: (result) => {
      setActive(result);
      setSearch('');
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (repository.trim()) catalog.mutate(repository.trim());
  }
  if (active && plugin && gatewayId) {
    return (
      <MarketplaceInstallPanel
        gatewayId={gatewayId}
        catalog={active}
        plugin={plugin}
        onBack={() => setPlugin(undefined)}
        onInstalled={() => qc.invalidateQueries({ queryKey: ['workspace-skills', gatewayId] })}
      />
    );
  }
  const needle = search.trim().toLowerCase();
  const entries =
    active?.entries.filter(({ name, description, category }) =>
      `${name} ${description ?? ''} ${category ?? ''}`.toLowerCase().includes(needle),
    ) ?? [];
  return (
    <Page
      title="Marketplace"
      intro="Browse a public GitHub marketplace and review the instructions before importing skills."
      actions={gatewayPicker}
      toolbar={
        active ? (
          <SearchField label="Search marketplace" value={search} onChange={setSearch} />
        ) : undefined
      }
    >
      <Card>
        <form className="grid gap-3" onSubmit={submit}>
          <InputField
            label="GitHub repository"
            value={repository}
            onChange={(event) => setRepository(event.target.value)}
            placeholder="owner/repository"
            required
            maxLength={240}
            disabled={!gatewayId || catalog.isPending}
          />
          <Button type="submit" variant="primary" disabled={!gatewayId || catalog.isPending}>
            {catalog.isPending ? 'Loading marketplace…' : 'Browse marketplace'}
          </Button>
        </form>
      </Card>
      {!gatewayId ? (
        <p role="status" className="text-sm text-muted">
          Choose a gateway to browse the marketplace.
        </p>
      ) : null}
      {catalog.error ? (
        <p role="alert" className="text-sm text-bad-ink">
          {catalog.error.message}
        </p>
      ) : null}
      {active ? (
        <section className="grid gap-2">
          <h2 className="font-medium">{active.name}</h2>
          <p className="text-sm text-muted">
            {active.repository} · {active.commit.slice(0, 7)}
          </p>
          {!entries.length ? <p className="text-sm text-muted">No matching plugins.</p> : null}
          {[...new Set(entries.map(({ category }) => category?.trim() || 'Other'))]
            .sort()
            .map((category) => {
              const group = entries
                .filter((entry) => (entry.category?.trim() || 'Other') === category)
                .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
              return (
                <section key={category} aria-label={category} className="grid gap-2">
                  <h3 className="text-sm font-medium">{category}</h3>
                  <CatalogGrid>
                    {group.map((entry) => (
                      <Card key={entry.name} padding="none">
                        <button
                          type="button"
                          disabled={!entry.available}
                          onClick={() => setPlugin(entry.name)}
                          className="flex h-full w-full min-w-0 items-start gap-3 rounded-control p-3 text-left enabled:hover:bg-glass-hover disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-accent"
                        >
                          {entry.available ? (
                            <Package size={18} aria-hidden="true" />
                          ) : (
                            <BookOpen size={18} aria-hidden="true" />
                          )}
                          <span className="min-w-0">
                            <span className="block font-medium">{entry.name}</span>
                            <span className="block text-sm text-muted">
                              {entry.reason ?? entry.description ?? entry.category}
                            </span>
                          </span>
                        </button>
                      </Card>
                    ))}
                  </CatalogGrid>
                </section>
              );
            })}
        </section>
      ) : null}
    </Page>
  );
}
