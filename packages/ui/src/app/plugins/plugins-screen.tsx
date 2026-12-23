'use client';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Cable, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  Action,
  ConfirmDialog,
  FilterSelect,
  PageBody,
  PageHeading,
  PageToolbar,
  SearchField,
  SettingsGroup,
  SettingsRow,
  TextArea,
  TextField,
} from '../../kit';
import { useUsage } from '../../lib/usage';
import { useActions } from '../../lib/workspace';
import { useRouter, useSearchParams } from '../../platform/navigation';
import { index, type Source, useDirectory } from '../library/directory';
import { CATEGORIES, serversOf } from '../settings/mcp-apps';
import { returnedConnector } from '../web-addresses';
import { AccountList, ToolList, toolsOf, useAccountChecks } from './connector-accounts';
import { ConnectorIcon } from './connector-icon';
import { type Connector, connectorsOf, narrowConnectors } from './connectors';
import { PluginList, PluginSection } from './plugin-list';

type Entry = {
  id: string;
  name: string;
  description: string;
  connector?: Connector;
  accounts: string[];
  disabled?: boolean;
};
async function read(source: Source) {
  const { api } = source;
  const [github, x, servers, health, custom] = await Promise.all([
    api.githubIntegration(),
    api.xIntegration().catch((e) => {
      if (e.status !== 404) throw e;
      return undefined;
    }),
    api.mcpServers(),
    api.health(),
    api.customConnectors().catch((e) => {
      if (e.status === 403 || e.status === 404) return [];
      throw e;
    }),
  ]);
  const entries: Entry[] = [];
  const matched = new Set<string>();
  for (const connector of connectorsOf({ github, x, servers })) {
    const { id, name, description, source: kind } = connector;
    const accounts =
      kind.kind === 'github'
        ? github.accounts.map((a) => a.login)
        : kind.kind === 'x'
          ? (x?.accounts.map((a) => `@${a.handle}`) ?? [])
          : serversOf(kind.app, servers).map((a) => a.name);
    if (kind.kind === 'app') {
      for (const account of accounts) matched.add(account);
      if (!accounts.length && kind.app.needsHttps && health.mode === 'local') continue;
    }
    entries.push({ id, name, description, connector, accounts });
  }
  for (const server of [
    ...custom,
    ...servers.filter((x) => !matched.has(x.name)).map((x) => ({ name: x.name, enabled: true })),
  ])
    entries.push({
      id: `custom:${server.name}`,
      name: server.name,
      description: `Custom MCP server · ${source.name}`,
      accounts: [server.name],
      disabled: !server.enabled,
    });
  return entries;
}

const initial = { q: '', gateway: '', category: '', status: '' };
const viewKey = ['view', 'catalog'];
export function Catalog({ id }: { id: string }) {
  useUsage('plugins');
  const { sources, open, active } = useDirectory();
  const router = useRouter();
  const params = useSearchParams().toString();
  useEffect(() => {
    const returned = returnedConnector(new URLSearchParams(params));
    if (returned) router.replace(`/plugins/${returned}/${encodeURIComponent(active)}?${params}`);
  }, [router, active, params]);
  const [filter, set] = useState(() => index.getQueryData<typeof initial>(viewKey) ?? initial);
  const change = (patch: Partial<typeof initial>) => {
    const last = { ...filter, ...patch };
    index.setQueryData(viewKey, last);
    set(last);
  };
  const { gateway, q, category, status } = filter;
  const reads = useQueries(
    {
      queries: sources.map((s) => ({
        queryKey: [s.id, 'catalog'],
        queryFn: () => read(s),
        enabled: s.available,
        refetchInterval: 60000,
      })),
    },
    index,
  );
  const available = sources.filter((s) => s.available);
  const failed = sources.filter((s, i) => !s.available || reads[i]?.isError);
  const list = new Map<
    string,
    { entry: Entry; targets: { source: Source; accounts: string[] }[]; count: number }
  >();
  for (const [i, s] of sources.entries()) {
    if (!s.available || reads[i]?.isError || (!id && gateway && s.id !== gateway)) continue;
    for (const entry of reads[i]?.data ?? []) {
      const key = entry.connector ? entry.id : JSON.stringify([s.id, entry.id]);
      const group = list.get(key) ?? { entry, targets: [], count: 0 };
      group.targets.push({ source: s, accounts: entry.accounts });
      group.count += entry.accounts.length;
      list.set(key, group);
    }
  }
  const configure = (s: Source, key: string) =>
    open(s.id, `/plugins/${encodeURIComponent(key)}/${encodeURIComponent(s.id)}`);
  const show = (key: string) => {
    const group = list.get(key);
    if (!group) return;
    const first = group.targets[0];
    if (first && (!group.entry.connector || (group.targets.length === 1 && !group.count)))
      configure(first.source, group.entry.id);
    else router.push(`/plugins/${encodeURIComponent(group.entry.id)}`);
  };
  const notice = failed.length > 0 && (
    <div className="flex items-center gap-2 text-sm text-muted" role="status">
      {failed.map((s) => `${s.name} · ${s.available ? 'Could not load' : s.status}`).join(', ')}
      <Action
        onClick={() =>
          void index.invalidateQueries({ predicate: (q) => q.queryKey[1] === 'catalog' })
        }
      >
        Retry
      </Action>
    </div>
  );
  if (id) {
    const group = list.get(id);
    const adding = id === 'add';
    const targets = adding
      ? available.map((source) => ({ source, accounts: [] as string[] }))
      : (group?.targets ?? []);
    return (
      <PageBody label="Connections">
        <PageHeading
          title={adding ? 'Add connector' : (group?.entry.name ?? 'Connections')}
          description={
            adding ? 'Choose where to install a custom MCP server.' : group?.entry.description
          }
          onBack={() => router.push('/plugins')}
        />
        {notice}
        <SettingsGroup title={adding ? 'Gateways' : 'Connections'}>
          {targets.map(({ source, accounts }) => (
            <SettingsRow
              key={source.id}
              title={source.name}
              description={accounts.join(', ') || 'Not connected'}
            >
              <Action size="small" onClick={() => configure(source, adding ? 'custom:' : id)}>
                {accounts.length ? 'Configure' : 'Connect'}
              </Action>
            </SettingsRow>
          ))}
        </SettingsGroup>
        {!targets.length && (
          <p className="text-sm text-muted">
            {reads.some((r) => r.isLoading) ? 'Loading…' : 'No compatible gateway available.'}
          </p>
        )}
      </PageBody>
    );
  }
  const items = [...list].flatMap(([key, { entry: e, count }]) => {
    if (category && category !== (e.connector?.category ?? 'custom')) return [];
    if (
      e.connector
        ? !narrowConnectors([e.connector], q).length
        : !e.name.toLowerCase().includes(q.trim().toLowerCase())
    )
      return [];
    return [
      {
        id: key,
        name: e.name,
        description: e.description,
        verified: !!e.connector,
        icon: e.connector ? <ConnectorIcon connector={e.connector} /> : <Cable size={16} />,
        meta: e.connector ? `By ${e.connector.by}` : e.disabled ? 'MCP · Disabled' : 'MCP',
        ...(count ? { status: `${count} connection${count === 1 ? '' : 's'}` } : {}),
      },
    ];
  });
  return (
    <PageBody label="Plugins" restoreKey="plugins">
      <PageHeading
        title="Plugins"
        description="Connect your agents to the tools and accounts on each gateway."
        actions={
          <Action
            tone="outline"
            size="field"
            onClick={() =>
              available.length === 1 && available[0]
                ? configure(available[0], 'custom:')
                : router.push('/plugins/add')
            }
          >
            <Plus size={15} />
            Add connector
          </Action>
        }
      />
      <PageToolbar>
        <SearchField
          label="Search plugins"
          value={q}
          onValueChange={(q) => change({ q })}
          className="min-w-40 flex-1"
        />
        {sources.length > 1 && (
          <FilterSelect
            label="Gateway"
            options={[
              { value: '', label: 'All gateways' },
              ...sources.map((s) => ({ value: s.id, label: s.name })),
            ]}
            value={gateway}
            onValueChange={(gateway) => change({ gateway })}
          />
        )}
        <FilterSelect
          label="Category"
          options={[
            { value: '', label: 'All categories' },
            ...Object.entries(CATEGORIES).map(([value, label]) => ({ value, label })),
            { value: 'custom', label: 'Custom' },
          ]}
          value={category}
          onValueChange={(category) => change({ category })}
        />
        <FilterSelect
          label="Status"
          options={[
            { value: '', label: 'All statuses' },
            { value: 'Connected', label: 'Connected' },
            { value: 'Available', label: 'Available' },
          ]}
          value={status}
          onValueChange={(status) => change({ status })}
        />
      </PageToolbar>
      {notice}
      {['Connected', 'Available'].map((title) => {
        const rows = items.filter((item) => !!item.status === (title === 'Connected'));
        return (
          (!status || status === title) &&
          rows.length > 0 && (
            <PluginSection key={title} title={title}>
              <PluginList items={rows} label={title} onOpen={show} />
            </PluginSection>
          )
        );
      })}
      {!items.some((item) => !status || !!item.status === (status === 'Connected')) && (
        <p className="text-sm text-muted">
          {reads.some((r) => r.isLoading) ? 'Loading plugins…' : 'No matching plugins.'}
        </p>
      )}
    </PageBody>
  );
}

export function CustomConnector({ name }: { name: string }) {
  const { api, mutate, busy } = useActions();
  const { active, sources } = useDirectory();
  const router = useRouter();
  const back = () => router.push('/plugins');
  const [transport, choose] = useState<'http' | 'stdio'>('http');
  const [auth, select] = useState<'none' | 'oauth' | 'headers'>('none');
  const [confirm, ask] = useState(false);
  const query = useQuery({
    queryKey: ['custom-connector', active, name],
    queryFn: () => api.customConnector(name),
    enabled: !!name,
    gcTime: 0,
  });
  const server = query.data;
  const checks = useAccountChecks(server?.customEnabled ? [server.name] : []);
  const tools = toolsOf(server ? [server] : [], checks);
  const refresh = async (action: () => Promise<unknown>, leave = false) => {
    const ok = await mutate(action, 'Saved.');
    if (ok) {
      void index.invalidateQueries({ queryKey: [active, 'catalog'] });
      if (leave) back();
      else await query.refetch();
    }
    return ok;
  };
  return (
    <PageBody label="Custom MCP server">
      <PageHeading
        title={name || 'Add connector'}
        description={`Custom MCP server · ${sources.find((s) => s.id === active)?.name}`}
        onBack={back}
      />
      {name ? (
        server ? (
          <>
            <SettingsGroup>
              <SettingsRow
                title={server.transport === 'stdio' ? 'Command' : 'HTTP server'}
                description={server.command ?? server.url}
              >
                <Action
                  disabled={busy}
                  onClick={() =>
                    void refresh(() =>
                      api.updateCustomConnector(name, { enabled: !server.customEnabled }),
                    )
                  }
                >
                  {server.customEnabled ? 'Disable' : 'Enable'}
                </Action>
                <Action tone="quiet" onClick={() => ask(true)}>
                  Remove
                </Action>
              </SettingsRow>
            </SettingsGroup>
            {server.customEnabled && (
              <AccountList
                service="MCP"
                checks={checks}
                accounts={[server]}
                rename={(_server, to) => refresh(() => api.renameMcpServer(name, to), true)}
                remove={() => refresh(() => api.deleteCustomConnector(name), true)}
              />
            )}
            {server.customEnabled && tools && (
              <ToolList
                tools={tools}
                off={server.disabledTools}
                onToggle={(tool) => {
                  const off = server.disabledTools ?? [];
                  void refresh(() =>
                    api.updateCustomConnector(name, {
                      disabledTools: off.includes(tool)
                        ? off.filter((t) => t !== tool)
                        : [...off, tool],
                    }),
                  );
                }}
              />
            )}
            <ConfirmDialog
              open={confirm}
              onOpenChange={ask}
              title={`Remove ${name}?`}
              phrase={name}
              action="Remove"
              busy={busy}
              run={() => void refresh(() => api.deleteCustomConnector(name), true)}
            >
              Agents on this gateway will lose access to this connection.
            </ConfirmDialog>
          </>
        ) : (
          <p role="status">{query.isError ? 'Could not load this connector.' : 'Loading…'}</p>
        )
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const field = (key: string) => String(data.get(key) ?? '').trim();
            const key = field('name');
            const ok = await mutate(
              () =>
                api.addCustomConnector({
                  name: key,
                  transport,
                  auth: transport === 'http' ? auth : 'none',
                  headers:
                    transport === 'http' && auth === 'headers'
                      ? [{ name: field('header'), value: field('value') }]
                      : [],
                  args: field('args') ? field('args').split('\n') : [],
                  env: [],
                  disabledTools: [],
                  ...(transport === 'http' ? { url: field('url') } : { command: field('command') }),
                }),
              'Connector added.',
            );
            if (ok)
              router.replace(
                `/plugins/${encodeURIComponent(`custom:${key}`)}/${encodeURIComponent(active)}`,
              );
          }}
        >
          <TextField
            name="name"
            label="Name"
            required
            pattern="[a-z0-9_]{1,30}"
            hint="Use lowercase letters, digits and underscores."
          />
          <FilterSelect
            label="Transport"
            value={transport}
            options={[
              { label: 'HTTP', value: 'http' },
              { label: 'Command', value: 'stdio' },
            ]}
            onValueChange={(v) => choose(v === 'http' ? 'http' : 'stdio')}
          />
          {transport === 'http' ? (
            <>
              <TextField label="Server URL" name="url" type="url" required />
              <FilterSelect
                label="Authentication"
                value={auth}
                options={[
                  { label: 'No authentication', value: 'none' },
                  { label: 'OAuth', value: 'oauth' },
                  { label: 'Header', value: 'headers' },
                ]}
                onValueChange={(v) =>
                  select(v === 'oauth' ? 'oauth' : v === 'headers' ? 'headers' : 'none')
                }
              />
              {auth === 'headers' && (
                <>
                  <TextField name="header" label="Header" required defaultValue="Authorization" />
                  <TextField
                    name="value"
                    type="password"
                    label="Value"
                    required
                    autoComplete="off"
                  />
                </>
              )}
            </>
          ) : (
            <>
              <TextField
                label="Command"
                name="command"
                required
                hint="Only use commands you trust. This runs on the selected gateway."
              />
              <TextArea label="Arguments" name="args" hint="One argument per line." />
            </>
          )}
          <div className="flex justify-end gap-2">
            <Action tone="quiet" onClick={back}>
              Cancel
            </Action>
            <Action type="submit" busy={busy} tone="primary">
              Save
            </Action>
          </div>
        </form>
      )}
    </PageBody>
  );
}
