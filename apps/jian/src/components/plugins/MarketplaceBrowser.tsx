import type { InstallPluginRequest, MarketplaceView, ServerAuthChoice } from '@jian/protocol';
import { ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import {
  useMarketplaceActions,
  useMarketplacePlugin,
  useMarketplaces,
  usePluginInstall,
  usePluginInstalls,
  usePluginUpdatePreview,
} from '../../hooks/useMarketplaces';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import type { Flow } from '../settings/McpFlow';
import { PluginMark } from './PluginMark';
import { PluginRow, PluginRows } from './PluginRow';

export function MarketplaceBrowser({
  url,
  openInstallId,
  onOpenInstall,
  flow,
}: {
  url: string;
  openInstallId?: string | null;
  onOpenInstall?: (id: string | null) => void;
  flow?: Flow;
}) {
  const marketplaces = useMarketplaces(url);
  const actions = useMarketplaceActions(url);
  const installs = usePluginInstalls(url);
  const [adding, setAdding] = useState(false);
  const [repo, setRepo] = useState('');
  const [removeMarketplaceId, setRemoveMarketplaceId] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [selected, setSelected] = useState<{ marketplace: MarketplaceView; name: string } | null>(
    null,
  );
  const [selectedInstall, setSelectedInstall] = useState<string | null>(null);
  useEffect(() => setSelectedInstall(openInstallId ?? null), [openInstallId]);
  const installDetail = usePluginInstall(url, selectedInstall);
  const updatePreview = usePluginUpdatePreview(
    url,
    installDetail.data?.plugin.updateAvailable ? selectedInstall : null,
  );
  const preview = useMarketplacePlugin(
    url,
    selected?.marketplace.id ?? null,
    selected?.name ?? null,
  );
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [authChoices, setAuthChoices] = useState<Record<string, ServerAuthChoice>>({});
  const closeInstalled = () => {
    setSelectedInstall(null);
    onOpenInstall?.(null);
  };
  const install = (expectedHash: string) => {
    if (!selected) return;
    const body: InstallPluginRequest = { expectedHash, values, auth: authChoices };
    actions.install.mutate(
      { marketplaceId: selected.marketplace.id, name: selected.name, body },
      {
        onSuccess: (installed) => {
          setSelected(null);
          const pending = installed.servers.find(({ needsSignIn }) => needsSignIn);
          if (pending) flow?.signIn(pending.accountId, pending.server);
        },
      },
    );
  };
  const update = () => {
    if (!selectedInstall || !updatePreview.data) return;
    actions.update.mutate(
      {
        id: selectedInstall,
        body: { expectedHash: updatePreview.data.bundle.hash, values, auth: authChoices },
      },
      {
        onSuccess: (installed) => {
          closeInstalled();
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
  const updateReady = (updatePreview.data?.fieldsAsked ?? []).every(({ server, field }) => {
    const auth = updatePreview.data?.bundle.servers.find((one) => one.name === server)?.auth;
    const oauth =
      auth?.type === 'oauth' ||
      (auth?.type === 'mixed' && (authChoices[server] ?? 'oauth') === 'oauth');
    if (oauth && field.key === 'api_key') return true;
    return Boolean((values[server]?.[field.key] ?? field.default ?? '').trim());
  });
  return (
    <>
      <section className="grid gap-3">
        {marketplaces.error ? (
          <div role="alert" className="grid gap-2 rounded-xl border border-bad/25 p-3">
            <p className="text-sm text-bad">{messageOf(marketplaces.error)}</p>
            <Button type="button" size="sm" onClick={() => void marketplaces.refetch()}>
              Retry marketplaces
            </Button>
          </div>
        ) : null}
        {installs.error ? (
          <div role="alert" className="grid gap-2 rounded-xl border border-bad/25 p-3">
            <p className="text-sm text-bad">{messageOf(installs.error)}</p>
            <Button type="button" size="sm" onClick={() => void installs.refetch()}>
              Retry installed plugins
            </Button>
          </div>
        ) : null}
        {installs.data?.items.length ? (
          <PluginRows label="Installed from marketplaces">
            {installs.data.items.map((plugin) => (
              <PluginRow
                key={plugin.id}
                mark="marketplace"
                name={plugin.display.displayName ?? plugin.name}
                description={plugin.display.description ?? plugin.marketplaceRepo}
                byline={plugin.marketplaceName}
                badge={
                  plugin.updateAvailable ? (
                    <span className="text-xs text-muted">Update available</span>
                  ) : null
                }
                onOpen={() => {
                  setSelectedInstall(plugin.id);
                  onOpenInstall?.(plugin.id);
                }}
              />
            ))}
          </PluginRows>
        ) : null}
        {marketplaces.data?.available ? (
          <header className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Marketplaces</h2>
            <Button type="button" size="sm" onClick={() => setAdding(true)}>
              Add marketplace
            </Button>
          </header>
        ) : marketplaces.data ? (
          <div className="grid gap-1">
            <h2 className="text-sm font-medium">Marketplaces</h2>
            <p className="text-sm text-muted">
              Sign in to a Jian Cloud account to browse marketplaces. You can still add MCP servers.
            </p>
          </div>
        ) : null}
        {marketplaces.data?.items.map((marketplace) => (
          <div key={marketplace.id} className="grid gap-2 rounded-2xl border border-glass-edge p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-medium">
                  {marketplace.displayName ?? marketplace.name ?? marketplace.repo}
                </h3>
                <p className="truncate text-xs text-muted">
                  {marketplace.repo}
                  {marketplace.reference ? ` @ ${marketplace.reference}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Refresh ${marketplace.repo}`}
                  onClick={() => actions.refresh.mutate(marketplace.id)}
                >
                  <RefreshCw size={14} />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${marketplace.repo}`}
                  onClick={() => setRemoveMarketplaceId(marketplace.id)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            </div>
            {marketplace.lastError ? (
              <p role="alert" className="text-xs text-bad">
                {marketplace.lastError}
              </p>
            ) : null}
            <PluginRows label="Plugins">
              {marketplace.entries.map((entry) => (
                <PluginRow
                  key={entry.name}
                  mark="marketplace"
                  name={entry.name}
                  description={entry.description ?? entry.unavailableReason ?? ''}
                  byline={entry.category ?? undefined}
                  badge={
                    entry.installId ? (
                      <span className="text-xs text-muted">
                        {entry.updateAvailable ? 'Update available' : 'Installed'}
                      </span>
                    ) : null
                  }
                  onOpen={() => setSelected({ marketplace, name: entry.name })}
                />
              ))}
            </PluginRows>
          </div>
        ))}
      </section>
      <Dialog open={adding} onOpenChange={setAdding} title="Add marketplace" closeButton>
        <form
          className="grid gap-4 p-6"
          onSubmit={(event) => {
            event.preventDefault();
            actions.add.mutate(repo.trim(), {
              onSuccess: () => {
                setAdding(false);
                setRepo('');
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
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!repo.trim() || actions.add.isPending}
            >
              Add
            </Button>
          </OverlayActions>
        </form>
      </Dialog>
      <Dialog
        open={selectedInstall !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeInstalled();
            onOpenInstall?.(null);
          }
        }}
        title={
          installDetail.data?.plugin.display.displayName ??
          installDetail.data?.plugin.name ??
          'Installed plugin'
        }
        closeButton
      >
        {installDetail.data ? (
          <div className="grid max-h-[75vh] gap-4 overflow-y-auto p-6">
            <p className="text-sm text-muted">
              Pinned to {installDetail.data.plugin.sourceCommit.slice(0, 12)} ·{' '}
              {installDetail.data.plugin.marketplaceName} (
              {installDetail.data.plugin.marketplaceRepo})
            </p>
            <section className="grid gap-2">
              <h3 className="text-sm font-medium">Installed skills</h3>
              {installDetail.data.plugin.skills.map((skill) => (
                <p key={skill} className="text-sm">
                  {installDetail.data.plugin.name}:{skill}
                </p>
              ))}
            </section>
            {installDetail.data.plugin.servers.length ? (
              <section className="grid gap-2">
                <h3 className="text-sm font-medium">Installed servers</h3>
                {installDetail.data.plugin.servers.map((server) => (
                  <p key={server.accountId} className="text-sm">
                    {server.server}
                    {server.needsSignIn ? ' · Sign-in required' : ''}
                  </p>
                ))}
              </section>
            ) : null}
            {installDetail.data.plugin.updateAvailable && updatePreview.data ? (
              <section className="grid gap-2">
                <h3 className="text-sm font-medium">Update preview</h3>
                <p className="text-sm text-muted">
                  {updatePreview.data.skillsAdded.length} skills added ·{' '}
                  {updatePreview.data.skillsChanged.length} changed ·{' '}
                  {updatePreview.data.skillsRemoved.length} removed ·{' '}
                  {updatePreview.data.serversAdded.length +
                    updatePreview.data.serversChanged.length}{' '}
                  servers changed
                </p>
                {[
                  ['Added skills', updatePreview.data.skillsAdded],
                  ['Changed skills', updatePreview.data.skillsChanged],
                  ['Removed skills', updatePreview.data.skillsRemoved],
                  ['Added servers', updatePreview.data.serversAdded],
                  ['Changed servers', updatePreview.data.serversChanged],
                  ['Removed servers', updatePreview.data.serversRemoved],
                ]
                  .filter(([, names]) => names.length > 0)
                  .map(([label, names]) => (
                    <p key={label as string} className="text-xs text-muted">
                      {label}: {(names as string[]).join(', ')}
                    </p>
                  ))}
                {updatePreview.data.bundle.servers
                  .filter((server) => server.auth.type === 'mixed')
                  .map((server) => (
                    <fieldset key={server.name} className="grid gap-1">
                      <legend className="text-xs text-muted">{server.name} authentication</legend>
                      <div className="flex gap-2">
                        {(['apiKey', 'oauth'] as const).map((choice) => (
                          <Button
                            key={choice}
                            type="button"
                            size="sm"
                            variant={
                              (authChoices[server.name] ?? 'oauth') === choice
                                ? 'primary'
                                : 'outline'
                            }
                            aria-pressed={(authChoices[server.name] ?? 'oauth') === choice}
                            onClick={() =>
                              setAuthChoices({ ...authChoices, [server.name]: choice })
                            }
                          >
                            {choice === 'apiKey' ? 'Use API key' : 'Sign in with OAuth'}
                          </Button>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                {updatePreview.data.fieldsAsked.map(({ server, field }) => (
                  <InputField
                    key={`${server}:${field.key}`}
                    label={`${server}: ${field.label}`}
                    type={field.secret ? 'password' : 'text'}
                    value={values[server]?.[field.key] ?? field.default ?? ''}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        [server]: { ...values[server], [field.key]: event.target.value },
                      })
                    }
                  />
                ))}
                {actions.update.error ? (
                  <div className="grid gap-2">
                    <p role="alert" className="text-sm text-bad">
                      {messageOf(actions.update.error)}
                    </p>
                    {(actions.update.error as { status?: number }).status === 409 ? (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          actions.update.reset();
                          void updatePreview.refetch();
                        }}
                      >
                        Reload update preview
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : !installDetail.data.plugin.updateAvailable ? (
              <p className="text-sm text-muted">This plugin is up to date.</p>
            ) : updatePreview.error ? (
              <div className="grid gap-2">
                <p role="alert" className="text-sm text-bad">
                  {messageOf(updatePreview.error)}
                </p>
                {(updatePreview.error as { status?: number }).status === 409 ? (
                  <Button type="button" size="sm" onClick={() => void updatePreview.refetch()}>
                    Reload update preview
                  </Button>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted">Loading update preview…</p>
            )}
            <OverlayActions>
              <Button type="button" variant="ghost" onClick={closeInstalled}>
                Close
              </Button>
              {installDetail.data.plugin.updateAvailable &&
              updatePreview.data &&
              !updatePreview.data.unchanged ? (
                <Button
                  type="button"
                  variant="primary"
                  onClick={update}
                  disabled={!updateReady || actions.update.isPending}
                >
                  Update plugin
                </Button>
              ) : null}
              <Button type="button" onClick={() => setConfirmUninstall(true)}>
                Uninstall
              </Button>
            </OverlayActions>
          </div>
        ) : (
          <div className="p-6">
            {installDetail.error ? (
              <p role="alert" className="text-sm text-bad">
                {messageOf(installDetail.error)}
              </p>
            ) : (
              <p className="text-sm text-muted">Loading installed plugin…</p>
            )}
          </div>
        )}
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
              <PluginMark id="marketplace" />
              <div>
                <h2 className="font-medium">
                  {preview.data.bundle.display.displayName ?? preview.data.bundle.name}
                </h2>
                <p className="text-sm text-muted">{preview.data.bundle.display.description}</p>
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
                  !preview.data.bundle.installable || !installReady || actions.install.isPending
                }
                onClick={() => install(preview.data.bundle.hash)}
              >
                {preview.data.installId ? 'Install another copy' : 'Install plugin'}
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
      <ConfirmDialog
        open={removeMarketplaceId !== null}
        title="Remove marketplace?"
        text="Installed plugins from this marketplace stay installed, but they can no longer be updated from this source."
        action="Remove marketplace"
        busy={actions.remove.isPending}
        onOpenChange={(open) => {
          if (!open) setRemoveMarketplaceId(null);
        }}
        onConfirm={() =>
          removeMarketplaceId &&
          actions.remove.mutate(removeMarketplaceId, {
            onSuccess: () => setRemoveMarketplaceId(null),
          })
        }
      />
      <ConfirmDialog
        open={confirmUninstall}
        title="Uninstall plugin?"
        text="Its tools, skills, server accounts, and saved secrets will be removed from every bot."
        action="Uninstall"
        busy={actions.uninstall.isPending}
        onOpenChange={setConfirmUninstall}
        onConfirm={() =>
          selectedInstall &&
          actions.uninstall.mutate(selectedInstall, {
            onSuccess: () => {
              setConfirmUninstall(false);
              closeInstalled();
            },
          })
        }
      />
    </>
  );
}
