import type {
  AgentSummary,
  InstallPluginRequest,
  MarketplaceView,
  ServerAuthChoice,
} from '@jian/protocol';
import { ChevronRight, ExternalLink, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import {
  useMarketplaceActions,
  useMarketplacePlugin,
  useMarketplaces,
  usePluginInstall,
} from '../../hooks/useMarketplaces';
import { GatewayError } from '../../platform/gatewayApi';
import { Button } from '../Button';
import { CatalogRows } from '../CatalogRows';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { Select } from '../Select';
import type { Flow } from '../settings/McpFlow';
import { ToolbarItem } from '../shell/slots';
import { MarketplacePluginPage } from './MarketplacePluginPage';
import { PluginMark } from './PluginMark';
import { PluginRow, RowBadge } from './PluginRow';
import { groupByCategory } from './pluginCategories';

const MARKETPLACE_PREVIEW_LIMIT = 6;
const orderEntries = (entries: MarketplaceView['entries']) =>
  [...entries].sort((left, right) => Number(right.installable) - Number(left.installable));

export function MarketplaceBrowser({
  url,
  flow,
  adding: addingProp,
  onAddingChange,
  showContent = true,
  query = '',
  category = 'all',
  marketplaceId,
  pluginName,
  installId,
  navigationEntryKey,
  thisMachineId,
  onOpenMarketplace,
  onOpenMarketplacePlugin,
  onBack,
  onBackMarketplace,
  onQueryChange,
  onCategoryChange,
  agents,
  onStartExample,
}: {
  url: string;
  flow?: Flow;
  adding?: boolean;
  onAddingChange?: (open: boolean) => void;
  showContent?: boolean;
  query?: string;
  category?: string;
  marketplaceId?: string | null;
  pluginName?: string | null;
  installId?: string;
  navigationEntryKey?: number;
  thisMachineId?: string | null;
  onOpenMarketplace?: (id: string) => void;
  onOpenMarketplacePlugin?: (marketplaceId: string, pluginName: string) => void;
  onBack?: () => void;
  onBackMarketplace?: () => void;
  onQueryChange?: (value: string) => void;
  onCategoryChange?: (value: string) => void;
  agents?: AgentSummary[];
  onStartExample?: (agentId: string, prompt: string) => void;
}) {
  const marketplaces = useMarketplaces(url);
  const actions = useMarketplaceActions(url);
  useEffect(() => {
    if (!marketplaces.error) return;
    const message =
      marketplaces.error instanceof GatewayError && marketplaces.error.status === 404
        ? 'This gateway may need an update to show marketplace plugins.'
        : 'Could not load marketplaces. Check the gateway and try again.';
    toast.error(message, {
      action: { label: 'Retry', onClick: () => void marketplaces.refetch() },
    });
  }, [marketplaces.error, marketplaces.refetch]);
  const [localAdding, setLocalAdding] = useState(false);
  const [localQuery, setLocalQuery] = useState(query);
  const [localCategory, setLocalCategory] = useState(category);
  const pageQuery = onQueryChange ? query : localQuery;
  const pageCategory = onCategoryChange ? category : localCategory;
  const changePageQuery = onQueryChange ?? setLocalQuery;
  const changePageCategory = onCategoryChange ?? setLocalCategory;
  const adding = addingProp ?? localAdding;
  const setAdding = onAddingChange ?? setLocalAdding;
  const [repo, setRepo] = useState('');
  const [selected, setSelected] = useState<{
    marketplace: MarketplaceView;
    name: string;
    icon: string | null;
    category: string | null;
  } | null>(null);
  const activeMarketplaceId = pluginName
    ? (marketplaceId ?? null)
    : (selected?.marketplace.id ?? null);
  const activePluginName = pluginName ?? selected?.name ?? null;
  const preview = useMarketplacePlugin(url, activeMarketplaceId, activePluginName);
  const installed = usePluginInstall(url, installId ?? null);
  const installedPlugin = installed.data?.plugin;
  const detail = installId ? installed : preview;
  const displayed = installed.data
    ? {
        marketplaceId: installed.data.plugin.marketplaceId,
        entry: installed.data.plugin.name,
        sourceRepo: installed.data.plugin.sourceRepo,
        sourceCommit: installed.data.plugin.sourceCommit,
        bundle: installed.data.bundle,
        installId: installed.data.plugin.id,
      }
    : preview.data;
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [authChoices, setAuthChoices] = useState<Record<string, ServerAuthChoice>>({});
  const install = (expectedHash: string) => {
    if (!activeMarketplaceId || !activePluginName) return;
    const body: InstallPluginRequest = {
      expectedHash,
      expectedSourceCommit: preview.data?.sourceCommit ?? null,
      machineId: thisMachineId ?? null,
      values,
      auth: authChoices,
    };
    actions.install.mutate(
      { marketplaceId: activeMarketplaceId, name: activePluginName, body },
      {
        onSuccess: (installed) => {
          toast.success(
            `${preview.data?.bundle.display.displayName ?? activePluginName} installed.`,
          );
          if (!pluginName) setSelected(null);
          const pending = installed.servers.find(({ needsSignIn }) => needsSignIn);
          if (pending) flow?.signIn(pending.accountId, pending.server);
        },
      },
    );
  };
  const installReady = (preview.data?.bundle.servers ?? []).every((server) =>
    server.fields.every((field) => {
      const oauth =
        server.auth.type === 'oauth' ||
        (server.auth.type === 'mixed' && (authChoices[server.name] ?? 'oauth') === 'oauth');
      if (oauth && field.key === 'api_key') return true;
      return Boolean((values[server.name]?.[field.key] ?? field.default ?? '').trim());
    }),
  );
  const needle = query.trim().toLowerCase();
  const matches = (...values: (string | null | undefined)[]) =>
    values.join(' ').toLowerCase().includes(needle);
  const personalMarketplaces = marketplaces.data?.items ?? [];
  const sourceMarketplaceId = installedPlugin?.marketplaceId ?? marketplaceId;
  const detailMarketplace = personalMarketplaces.find(({ id }) => id === sourceMarketplaceId);
  const detailEntry = detailMarketplace?.entries.find(
    ({ name }) => name === (installedPlugin?.name ?? pluginName),
  );
  const marketplaceCategoryOptions = [
    { value: 'all', label: 'All categories' },
    ...Array.from(
      new Set(
        (detailMarketplace?.entries ?? [])
          .map(({ category: value }) => value)
          .filter((value): value is string => Boolean(value)),
      ),
    )
      .sort((left, right) => left.localeCompare(right))
      .map((value) => ({
        value,
        label: value.charAt(0).toLocaleUpperCase('en-US') + value.slice(1),
      })),
  ];
  const marketplaceNeedle = pageQuery.trim().toLowerCase();
  const marketplaceEntries = orderEntries(
    (detailMarketplace?.entries ?? []).filter(
      (entry) =>
        (marketplaceNeedle.length === 0 ||
          `${entry.name} ${entry.description ?? ''} ${entry.category ?? ''}`
            .toLowerCase()
            .includes(marketplaceNeedle)) &&
        (pageCategory === 'all' || entry.category === pageCategory),
    ),
  );
  const marketplaceEntryGroups = groupByCategory(
    marketplaceEntries,
    ({ category: value }) => value,
    ({ name }) => name,
  );
  const shownGroups = personalMarketplaces.flatMap((marketplace) => {
    const sourceMatches = matches(marketplace.displayName, marketplace.name, marketplace.repo);
    const entries = orderEntries(
      marketplace.entries.filter(
        (entry) =>
          (sourceMatches || matches(entry.name, entry.description, entry.category)) &&
          (category === 'all' || entry.category === category),
      ),
    );
    return entries.length > 0 ? [{ marketplace, entries }] : [];
  });
  const entryRows = (marketplace: MarketplaceView, entries: MarketplaceView['entries']) =>
    entries.map((entry) => (
      <PluginRow
        key={entry.name}
        mark={entry.name}
        iconUrl={entry.icon}
        name={entry.name}
        description={entry.description?.trim() || 'No description'}
        byline={entry.category ? `Plugin · ${entry.category}` : 'Plugin'}
        native={false}
        marketplace
        badge={
          !entry.installable ? (
            <RowBadge tone="quiet">Unsupported</RowBadge>
          ) : entry.installId ? (
            <RowBadge tone="info">Installed</RowBadge>
          ) : null
        }
        category={entry.category}
        onOpen={() => {
          if (onOpenMarketplacePlugin) onOpenMarketplacePlugin(marketplace.id, entry.name);
          else
            setSelected({
              marketplace,
              name: entry.name,
              icon: entry.icon,
              category: entry.category,
            });
        }}
      />
    ));
  return (
    <>
      {showContent ? (
        pluginName || installId ? (
          <MarketplacePluginPage
            key={`${navigationEntryKey ?? 'local'}:${installId ?? marketplaceId ?? ''}:${pluginName ?? ''}`}
            marketplace={
              detailMarketplace ??
              (installedPlugin
                ? {
                    displayName: null,
                    name: installedPlugin.marketplaceName,
                    repo: installedPlugin.marketplaceRepo,
                  }
                : undefined)
            }
            navigationEntryKey={navigationEntryKey}
            pluginName={installedPlugin?.name ?? pluginName ?? 'Plugin'}
            icon={detailEntry?.icon}
            category={detailEntry?.category}
            preview={displayed}
            agents={agents}
            onStartExample={onStartExample}
            loading={detail.isPending}
            previewError={detail.error}
            installError={actions.install.error}
            installing={actions.install.isPending}
            installReady={installReady}
            values={values}
            authChoices={authChoices}
            onChangeValue={(server, field, value) =>
              setValues((current) => ({
                ...current,
                [server]: { ...current[server], [field]: value },
              }))
            }
            onChangeAuth={(server, choice) =>
              setAuthChoices((current) => ({ ...current, [server]: choice }))
            }
            onInstall={install}
            download={
              thisMachineId && displayed?.installId
                ? {
                    busy: actions.download.isPending,
                    start: () => {
                      const id = displayed?.installId;
                      if (id) actions.download.mutate({ id, machine: thisMachineId });
                    },
                  }
                : undefined
            }
            onRetry={() => void detail.refetch()}
            onReload={() => {
              actions.install.reset();
              void preview.refetch();
            }}
            onBack={onBack}
            onBackMarketplace={
              onBackMarketplace ??
              (detailMarketplace && onOpenMarketplace
                ? () => onOpenMarketplace(detailMarketplace.id)
                : undefined)
            }
          />
        ) : marketplaceId ? (
          <>
            <ToolbarItem placement="start">
              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[13px]">
                <button
                  type="button"
                  onClick={onBack}
                  className="truncate text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  Plugins
                </button>
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
                <span aria-current="page" className="truncate text-ink">
                  {detailMarketplace?.displayName ?? detailMarketplace?.name ?? 'Marketplace'}
                </span>
              </nav>
            </ToolbarItem>
            <Page
              title={detailMarketplace?.displayName ?? detailMarketplace?.name ?? 'Marketplace'}
              intro={
                detailMarketplace ? (
                  <a
                    className="inline-flex min-w-0 items-center gap-1 text-muted transition-colors hover:text-ink"
                    href={`https://github.com/${detailMarketplace.repo}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="truncate">{detailMarketplace.repo}</span>
                    <ExternalLink size={12} className="shrink-0" />
                  </a>
                ) : undefined
              }
              toolbar={
                <div className="flex w-full min-w-0 items-center gap-2">
                  <SearchField
                    label="Search marketplace plugins"
                    value={pageQuery}
                    onChange={changePageQuery}
                  />
                  <Select
                    label="Filter by category"
                    value={pageCategory}
                    options={marketplaceCategoryOptions}
                    onChange={changePageCategory}
                  />
                </div>
              }
            >
              {detailMarketplace ? (
                <div className="grid gap-3">
                  {detailMarketplace.lastError ? (
                    <p role="alert" className="text-xs text-bad">
                      {detailMarketplace.lastError}
                    </p>
                  ) : null}
                  <section aria-label="Plugins" className="grid gap-4">
                    <h2 className="text-sm font-medium">Plugins</h2>
                    {marketplaceEntryGroups.map(({ category: group, items }) => (
                      <CatalogRows key={group} label={group} headingLevel="h3">
                        {entryRows(detailMarketplace, items)}
                      </CatalogRows>
                    ))}
                  </section>
                  {marketplaceEntries.length === 0 ? (
                    <p className="text-sm text-muted">No plugins match these filters.</p>
                  ) : null}
                </div>
              ) : marketplaces.isPending ? (
                <p className="text-sm text-muted">Loading marketplace…</p>
              ) : (
                <p className="text-sm text-muted">Marketplace not found.</p>
              )}
            </Page>
          </>
        ) : (
          <section className="grid gap-8">
            {marketplaces.data && !marketplaces.data.available ? (
              <p className="text-sm text-muted">
                Sign in to a Jian Cloud account to browse marketplaces.
              </p>
            ) : null}
            {shownGroups.map(({ marketplace, entries }) => {
              const visibleEntries = entries.slice(0, MARKETPLACE_PREVIEW_LIMIT);
              const remainingEntries = entries.slice(MARKETPLACE_PREVIEW_LIMIT);
              const marketplaceName =
                marketplace.displayName ?? marketplace.name ?? marketplace.repo;
              return (
                <section key={marketplace.id} className="grid gap-2">
                  {marketplace.lastError ? (
                    <p role="alert" className="text-xs text-bad">
                      {marketplace.lastError}
                    </p>
                  ) : null}
                  <CatalogRows label={marketplaceName}>
                    {entryRows(marketplace, visibleEntries)}
                  </CatalogRows>
                  {remainingEntries.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => onOpenMarketplace?.(marketplace.id)}
                      className="flex w-fit items-center gap-3 rounded-lg py-2 text-sm text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                      aria-label={`View all ${entries.length} plugins in ${marketplaceName}`}
                    >
                      <span className="flex items-center pl-1">
                        {remainingEntries.slice(0, 3).map((entry, index) => (
                          <span
                            key={entry.name}
                            className={`relative ${index === 0 ? 'z-30' : index === 1 ? '-ml-3 z-20' : '-ml-3 z-10'}`}
                          >
                            <PluginMark
                              id={entry.name}
                              iconUrl={entry.icon}
                              category={entry.category}
                              size={16}
                              opaque
                            />
                          </span>
                        ))}
                      </span>
                      View {remainingEntries.length} more
                    </button>
                  ) : null}
                </section>
              );
            })}
            {marketplaces.data?.available && shownGroups.length === 0 ? (
              <p className="text-sm text-muted">No user plugins match.</p>
            ) : null}
          </section>
        )
      ) : null}
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!actions.add.isPending) setAdding(open);
        }}
        title="Add marketplace"
        closeButton
      >
        <form
          className="grid gap-4 p-6"
          aria-busy={actions.add.isPending}
          onSubmit={(event) => {
            event.preventDefault();
            actions.add.mutate(repo.trim(), {
              onSuccess: () => {
                setAdding(false);
                setRepo('');
                toast.success('Marketplace added.');
              },
            });
          }}
        >
          <p className="text-sm text-muted">
            Add a GitHub repository containing an agent plugin marketplace.
          </p>
          <InputField
            label="GitHub repository"
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
            placeholder="owner/repo or https://github.com/owner/repo"
            autoComplete="off"
          />
          {actions.add.error ? (
            <p role="alert" className="text-sm text-bad">
              {messageOf(actions.add.error)}
            </p>
          ) : null}
          <OverlayActions>
            <Button
              type="button"
              variant="ghost"
              disabled={actions.add.isPending}
              onClick={() => setAdding(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!repo.trim() || actions.add.isPending}
            >
              {actions.add.isPending ? <LoaderCircle size={15} className="animate-spin" /> : null}
              {actions.add.isPending ? 'Adding…' : 'Add'}
            </Button>
          </OverlayActions>
        </form>
      </Dialog>
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={selected?.name ?? 'Plugin'}
        closeButton
      >
        {preview.data ? (
          <div className="grid max-h-[75vh] gap-5 overflow-y-auto p-6">
            <header className="flex items-start gap-3">
              <PluginMark id="marketplace" iconUrl={selected?.icon} category={selected?.category} />
              <div>
                <h2 className="font-medium">
                  {preview.data.bundle.display.displayName ?? preview.data.bundle.name}
                </h2>
                <p className="text-sm text-muted">
                  {preview.data.bundle.display.description?.trim() || 'No description'}
                </p>
                {preview.data.bundle.display.author || preview.data.bundle.display.version ? (
                  <p className="text-xs text-muted">
                    {preview.data.bundle.display.author
                      ? `By ${preview.data.bundle.display.author}`
                      : ''}
                    {preview.data.bundle.display.author && preview.data.bundle.display.version
                      ? ' · '
                      : ''}
                    {preview.data.bundle.display.version
                      ? `Version ${preview.data.bundle.display.version}`
                      : ''}
                  </p>
                ) : null}
                <a
                  className="inline-flex items-center gap-1 text-xs text-muted"
                  href={`https://github.com/${preview.data.sourceRepo}/tree/${preview.data.sourceCommit}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {preview.data.sourceRepo} <ExternalLink size={12} />
                </a>
              </div>
            </header>
            {actions.install.error ? (
              <div className="grid gap-2">
                <p role="alert" className="text-sm text-bad">
                  {messageOf(actions.install.error)}
                </p>
                {(actions.install.error as { status?: number }).status === 409 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      actions.install.reset();
                      void preview.refetch();
                    }}
                  >
                    Reload preview
                  </Button>
                ) : null}
              </div>
            ) : null}
            {preview.data.bundle.skills.map((skill) => (
              <section key={skill.name} className="grid gap-1">
                <h3 className="text-sm font-medium">Skill: {skill.name}</h3>
                {skill.files.map((file) => (
                  <details key={file.path} className="rounded-lg border border-glass-edge p-3">
                    <summary className="cursor-pointer text-xs">{file.path}</summary>
                    <pre className="mt-2 whitespace-pre-wrap text-xs text-muted">{file.text}</pre>
                  </details>
                ))}
                {skill.withoutCounterpart.map((name) => (
                  <p key={name} className="text-xs text-muted">
                    No Jian tool for {name}
                  </p>
                ))}
              </section>
            ))}
            {preview.data.bundle.servers.map((server) => (
              <section
                key={server.name}
                className="grid gap-2 rounded-xl border border-glass-edge p-3"
              >
                <h3 className="text-sm font-medium">Server: {server.name}</h3>
                <code className="break-all text-xs text-muted">{server.url}</code>
                <p className="text-xs text-muted">
                  Authentication:{' '}
                  {server.auth.type === 'apiKey'
                    ? 'API key'
                    : server.auth.type === 'oauth'
                      ? 'OAuth'
                      : server.auth.type === 'mixed'
                        ? 'API key or OAuth'
                        : 'None'}
                  {server.auth.type === 'oauth' && server.auth.clientId
                    ? ` · Client ID ${server.auth.clientId}`
                    : ''}
                </p>
                {server.auth.type === 'mixed' ? (
                  <fieldset className="grid gap-1">
                    <legend className="sr-only">{server.name} authentication</legend>
                    {(['apiKey', 'oauth'] as const).map((choice) => (
                      <Button
                        key={choice}
                        type="button"
                        size="sm"
                        variant={
                          (authChoices[server.name] ?? 'oauth') === choice ? 'primary' : 'outline'
                        }
                        aria-pressed={(authChoices[server.name] ?? 'oauth') === choice}
                        onClick={() => setAuthChoices({ ...authChoices, [server.name]: choice })}
                      >
                        {choice === 'apiKey' ? 'Use API key' : 'Sign in with OAuth'}
                      </Button>
                    ))}
                  </fieldset>
                ) : null}
                {server.headers.map(([name, value]) => (
                  <p key={name} className="text-xs text-muted">
                    Header: {name}: {value}
                  </p>
                ))}
                {server.fields.map((field) => (
                  <InputField
                    key={field.key}
                    label={field.label}
                    type={field.secret ? 'password' : 'text'}
                    value={values[server.name]?.[field.key] ?? field.default ?? ''}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        [server.name]: { ...values[server.name], [field.key]: event.target.value },
                      })
                    }
                  />
                ))}
              </section>
            ))}
            {preview.data.bundle.unsupported.map((item) => (
              <p key={`${item.kind}:${item.name}`} className="text-xs text-muted">
                Unsupported {item.kind} {item.name}: {item.reason}
              </p>
            ))}
            <OverlayActions>
              <Button type="button" variant="ghost" onClick={() => setSelected(null)}>
                Close
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={
                  !preview.data.bundle.installable ||
                  !installReady ||
                  actions.install.isPending ||
                  Boolean(preview.data.installId)
                }
                onClick={() => install(preview.data.bundle.hash)}
              >
                {preview.data.installId ? 'Installed' : 'Install plugin'}
              </Button>
            </OverlayActions>
          </div>
        ) : (
          <div className="p-6">
            {preview.isError ? (
              <div className="grid gap-2">
                <p role="alert" className="text-sm text-bad">
                  {messageOf(preview.error)}
                </p>
                {(preview.error as { status?: number }).status === 409 ? (
                  <Button type="button" size="sm" onClick={() => void preview.refetch()}>
                    Reload preview
                  </Button>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted">Loading plugin…</p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
