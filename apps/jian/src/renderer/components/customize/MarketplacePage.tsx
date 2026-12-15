import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Package } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../../../shared/desktop';
import { type MarketplaceCatalog, marketplaceApi } from '../../api/marketplace';
import { Button } from '../ui/Button';
import { EmptyState, NoMatches } from '../ui/EmptyState';

import { InputField } from '../ui/InputField';
import { Overlay } from '../ui/Overlay';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';
import { CatalogGrid } from './CatalogGrid';
import { MarketplaceInstallPanel } from './MarketplaceInstallPanel';
import { PluginCatalogRow } from './PluginCatalogRow';
import { type PluginToolbar, pluginIntro } from './PluginCatalogToolbar';

type MarketplaceProps = {
  toolbar: PluginToolbar;
  adding: boolean;
  onAddingChange: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  storedMarketplace?: { gatewayId: string; catalog: MarketplaceCatalog };
  onMarketplaceChange: (marketplace: { gatewayId: string; catalog: MarketplaceCatalog }) => void;
};
export function MarketplacePage({
  gateways,
  ...props
}: MarketplaceProps & { gateways: readonly GatewayConnection[] }) {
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
      {...props}
      gatewayPicker={
        gateways.length > 1 || (!gateway && gateways.length) ? (
          <div className="w-40 max-w-full shrink-0">
            <Select
              look="field"
              compact
              label="Workspace gateway"
              value={gateway?.id ?? null}
              options={gateways.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={setSelected}
            />
          </div>
        ) : null
      }
    />
  );
}

function MarketplaceCatalogPage({
  gatewayId,
  gatewayPicker,
  toolbar,
  adding,
  onAddingChange,
  query: search,
  onQueryChange: setSearch,
  storedMarketplace,
  onMarketplaceChange,
}: MarketplaceProps & {
  gatewayId?: string;
  gatewayPicker: React.ReactNode;
}) {
  const [repository, setRepository] = useState('');
  const active =
    storedMarketplace?.gatewayId === gatewayId ? storedMarketplace?.catalog : undefined;
  const [category, setCategory] = useState('');
  const [plugin, setPlugin] = useState<string>();
  const qc = useQueryClient();
  const catalog = useMutation({
    mutationFn: (value: string) => {
      if (!gatewayId) throw new Error('Choose a gateway first.');
      return marketplaceApi.catalog(gatewayId, value);
    },
    onSuccess: (result) => {
      if (gatewayId) onMarketplaceChange({ gatewayId, catalog: result });
      setSearch('');
      setCategory('');
      onAddingChange(false);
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
  const categoryOf = (raw?: string) => raw?.trim() || 'Other';
  const categories = [
    ...new Set(active?.entries.map((entry) => categoryOf(entry.category)) ?? []),
  ].sort();
  const entries =
    active?.entries
      .filter(({ name, description, category }) =>
        `${name} ${description ?? ''} ${category ?? ''}`.toLowerCase().includes(needle),
      )
      ?.filter((entry) => !category || categoryOf(entry.category) === category) ?? [];
  return (
    <Page
      title="Plugins"
      intro={pluginIntro}
      actions={gatewayPicker}
      toolbar={toolbar({
        query: search,
        onQueryChange: setSearch,
        category,
        categories,
        onCategoryChange: setCategory,
      })}
    >
      {adding ? (
        <Overlay size="form" title="Add marketplace" open={adding} onOpenChange={onAddingChange}>
          <div className="grid gap-3 p-7">
            <h2 className="text-lg font-semibold">Add marketplace</h2>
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
              {catalog.error ? (
                <p role="alert" className="text-sm text-bad-ink">
                  {catalog.error.message}
                </p>
              ) : null}
              <Button type="submit" variant="primary" disabled={!gatewayId || catalog.isPending}>
                {catalog.isPending ? 'Loading marketplace…' : 'Browse marketplace'}
              </Button>
            </form>
          </div>
        </Overlay>
      ) : null}
      {!gatewayId ? (
        <EmptyState
          placement="page"
          icon={Package}
          title="Gateway required"
          description="Connect or select a gateway to browse a marketplace."
        />
      ) : !active ? (
        <EmptyState
          placement="page"
          icon={Package}
          title="No marketplace selected"
          description="Browse a public GitHub marketplace to find plugins and import skills."
          action={
            <Button type="button" size="field" onClick={() => onAddingChange(true)}>
              Add marketplace
            </Button>
          }
        />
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
          {!entries.length ? (
            needle || category ? (
              <NoMatches
                title="No matching plugins"
                onClear={() => {
                  setSearch('');
                  setCategory('');
                }}
              />
            ) : (
              <EmptyState
                placement="page"
                icon={Package}
                title="No plugins available"
                description="This marketplace has no plugins to browse."
              />
            )
          ) : null}
          {[...new Set(entries.map(({ category }) => category?.trim() || 'Other'))]
            .sort()
            .map((category) => {
              const group = entries
                .filter((entry) => (entry.category?.trim() || 'Other') === category)
                .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
              return (
                <section key={category} aria-label={category} className="grid gap-2">
                  <h3 className="text-sm font-medium">{category}</h3>
                  <CatalogGrid catalog>
                    {group.map((entry) => (
                      <PluginCatalogRow
                        key={entry.name}
                        name={entry.name}
                        icon={
                          entry.available ? (
                            <Package size={18} aria-hidden="true" />
                          ) : (
                            <BookOpen size={18} aria-hidden="true" />
                          )
                        }
                        description={entry.reason ?? entry.description ?? ''}
                        byline="Marketplace plugin"
                        disabled={!entry.available}
                        onOpen={() => setPlugin(entry.name)}
                      />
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
