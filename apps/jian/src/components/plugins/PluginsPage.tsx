import { Menu } from '@base-ui/react/menu';
import type { AgentSummary } from '@jian/protocol';
import { ChevronDown, Plus, Server } from 'lucide-react';
import { useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useBrowserConnect } from '../../hooks/useBrowserConnect';
import { useMarketplaces } from '../../hooks/useMarketplaces';
import { useMcpServers } from '../../hooks/useMcp';
import { usePluginActions, usePlugins } from '../../hooks/usePlugins';
import type { McpServerView } from '../../lib/mcpServer';
import {
  MARKETPLACE_PREFIX,
  MCP_PREFIX,
  marketplacePluginFromPlace,
  marketplacePluginPlace,
} from '../../lib/places';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { popupOption, popupSurface } from '../popup';
import { SearchField } from '../SearchField';
import { Select, type SelectOption } from '../Select';
import { McpFlow } from '../settings/McpFlow';
import { Empty, Trouble } from '../settings/parts';
import { MarketplaceBrowser } from './MarketplaceBrowser';
import { McpServerDialog } from './McpServerDialog';
import { PluginDetailPage } from './PluginDetailPage';
import { PluginRow, PluginRows, RowBadge } from './PluginRow';
import { pluginDetails } from './pluginDetails';

/** How an MCP server stands, in the words and colour of its row. */
const standing: Record<McpServerView['status'], [string, 'good' | 'bad' | 'quiet']> = {
  connected: ['Connected', 'good'],
  checking: ['Checking…', 'quiet'],
  needsSignIn: ['Needs sign-in', 'quiet'],
  failed: ['Not connected', 'bad'],
};

/** Older gateways ship Linear without the description added to its catalog declaration. */
const descriptionOf = (plugin: { id: string; description: string }) =>
  plugin.description ||
  (plugin.id === 'linear' ? 'Issues, projects and teams for every agent.' : '');

/**
 * What the agents can use, in the conversation's place: the plugins Jian provides and the MCP
 * servers the owner added, which are plugins too. Each is on for every agent once it is there; an
 * agent's own settings turn one off for that agent.
 */
export function PluginsPage({
  gatewayUrl,
  plugin: routed,
  navigationEntryKey,
  thisMachineId,
  onOpenPlugin,
  agents = [],
  onStartExample = () => {},
}: {
  gatewayUrl: string;
  navigationEntryKey?: number;
  thisMachineId?: string | null;
  /** A native plugin, `mcp:<account>`, or `marketplace:<id>` route. */
  plugin?: string;
  /** Tells the route a dialog opened or closed, so the sidebar and Back follow it. */
  onOpenPlugin?: (id: string | null) => void;
  agents?: AgentSummary[];
  onStartExample?: (agentId: string, prompt: string) => void;
}) {
  const { plugins, accounts } = usePlugins(gatewayUrl);
  const mcp = useMcpServers(gatewayUrl);
  const marketplaces = useMarketplaces(gatewayUrl);
  const { connect, disconnect, renameAccount } = usePluginActions(gatewayUrl);
  const browser = useBrowserConnect(gatewayUrl);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [tab, setTab] = useState<'jian' | 'personal' | 'mcp'>('jian');
  const [addingMarketplace, setAddingMarketplace] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  // The app owns navigation when it gives us a route callback. Keeping a second selection here
  // would make Back change the route while this stale value kept the plugin page open.
  const openId = onOpenPlugin ? routed : local;
  const setOpenId = (id: string | null) => {
    if (onOpenPlugin) onOpenPlugin(id);
    else setLocal(id);
  };
  const [leaving, setLeaving] = useState<string | null>(null);
  const accountsOf = (id: string) =>
    accounts.data?.filter((one) => one.plugin === id && one.scope.type === 'shared') ?? [];
  const needle = query.trim().toLowerCase();
  const matches = (...words: (string | null)[]) => words.join(' ').toLowerCase().includes(needle);
  const personalMarketplaces = marketplaces.data?.items ?? [];
  const allServers = (mcp.data ?? []).filter(({ scope }) => scope.type === 'shared');
  const hasPersonalMarketplaces = personalMarketplaces.length > 0;
  const hasMcpServers = allServers.length > 0;
  const activeTab =
    tab === 'personal' && !hasPersonalMarketplaces
      ? 'jian'
      : tab === 'mcp' && !hasMcpServers
        ? 'jian'
        : tab;
  const changeTab = (next: typeof tab) => {
    setTab(next);
    setCategory('all');
  };
  const categoryValues =
    activeTab === 'personal'
      ? personalMarketplaces.flatMap((marketplace) =>
          marketplace.entries
            .map(({ category: value }) => value)
            .filter((value): value is string => Boolean(value)),
        )
      : activeTab === 'jian'
        ? (plugins.data?.items ?? [])
            .filter(({ id }) => id !== 'mcp')
            .map(({ id }) => pluginDetails[id]?.category)
            .filter((value): value is string => Boolean(value))
        : [];
  const categoryOptions: SelectOption[] = [
    { value: 'all', label: 'All categories' },
    ...Array.from(new Set(categoryValues))
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({
        value,
        label: value.charAt(0).toLocaleUpperCase('en-US') + value.slice(1),
      })),
  ];
  // MCP servers are added with their own form, not connected as the `mcp` plugin.
  const shown = (plugins.data?.items ?? [])
    .filter(({ id }) => id !== 'mcp')
    .filter((plugin) => matches(plugin.name, descriptionOf(plugin)))
    .filter((plugin) => category === 'all' || pluginDetails[plugin.id]?.category === category);
  // An agent's own server is listed in that agent's settings.
  const servers = allServers.filter(({ name, url, command }) => matches(name, url, command));
  const connected = shown.filter(({ id }) => accountsOf(id).length > 0);
  const available = shown.filter(({ id }) => accountsOf(id).length === 0);
  const loading = plugins.isPending || accounts.isPending || mcp.isPending;
  const failure = plugins.error ?? accounts.error ?? mcp.error;
  const selected = plugins.data?.items.find(({ id }) => id === openId);
  const opened = selected ? { ...selected, description: descriptionOf(selected) } : undefined;
  const marketplacePlugin = marketplacePluginFromPlace(openId);
  const marketplaceRouteId = openId?.startsWith(MARKETPLACE_PREFIX)
    ? openId.slice(MARKETPLACE_PREFIX.length)
    : null;
  const openServer = openId?.startsWith(MCP_PREFIX)
    ? mcp.data?.find(({ id }) => `${MCP_PREFIX}${id}` === openId)
    : undefined;
  const leaver = accounts.data?.find(({ id }) => id === leaving);

  const open = (id: string) => {
    connect.reset();
    browser.cancel();
    setOpenId(id);
  };
  const rows = (list: typeof shown) =>
    list.map((plugin) => (
      <PluginRow
        key={plugin.id}
        mark={plugin.id}
        name={plugin.name}
        description={descriptionOf(plugin)}
        byline="Plugin · By Jian"
        badge={accountsOf(plugin.id).length > 0 ? <RowBadge>Connected</RowBadge> : null}
        suspended={accountsOf(plugin.id).some(({ state }) => state === 'suspended')}
        onOpen={() => open(plugin.id)}
      />
    ));
  return (
    <McpFlow gatewayUrl={gatewayUrl}>
      {(flow) => (
        <>
          {opened ? (
            <PluginDetailPage
              plugin={opened}
              accounts={accountsOf(opened.id)}
              fields={{
                busy: connect.isPending,
                error: connect.error,
                onConnect: (settings) => connect.mutate({ plugin: opened, settings }),
              }}
              browser={{
                phase: browser.phase(opened.id),
                ready: browser.ready,
                starting: browser.starting,
                error: browser.error,
                onStart: () => browser.start(opened),
                onReopen: browser.reopen,
                onCancel: browser.cancel,
              }}
              onBack={() => {
                browser.cancel();
                setOpenId(null);
              }}
              onDisconnect={(account) => {
                setLeaving(account.id);
              }}
              onRenameAccount={async (account, name) => {
                await renameAccount.mutateAsync({ id: account.id, name });
              }}
              renaming={renameAccount.isPending}
              agents={agents}
              onStartExample={onStartExample}
            />
          ) : marketplacePlugin ? (
            <MarketplaceBrowser
              url={gatewayUrl}
              thisMachineId={thisMachineId}
              navigationEntryKey={navigationEntryKey}
              flow={flow}
              marketplaceId={marketplacePlugin.marketplaceId}
              pluginName={marketplacePlugin.pluginName}
              onBack={() => setOpenId(null)}
              onBackMarketplace={() =>
                setOpenId(`${MARKETPLACE_PREFIX}${marketplacePlugin.marketplaceId}`)
              }
            />
          ) : marketplaceRouteId ? (
            <MarketplaceBrowser
              url={gatewayUrl}
              navigationEntryKey={navigationEntryKey}
              flow={flow}
              marketplaceId={marketplaceRouteId}
              query={query}
              onBack={() => setOpenId(null)}
              onOpenMarketplacePlugin={(id, name) => open(marketplacePluginPlace(id, name))}
              onQueryChange={setQuery}
            />
          ) : (
            <Page
              title="Plugins"
              intro="What your agents can use. An installed plugin is on for every agent; turn it off for one in that agent's settings, under Plugins."
              toolbar={
                <div className="grid w-full min-w-0 gap-5">
                  <div className="flex min-w-0 items-center gap-2">
                    <SearchField label="Search plugins" value={query} onChange={setQuery} />
                    <Select
                      label="Filter by category"
                      value={category}
                      options={categoryOptions}
                      onChange={setCategory}
                    />
                    <Menu.Root>
                      <Menu.Trigger className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-sm font-medium text-canvas outline-none transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-accent data-popup-open:opacity-80">
                        Adicionar
                        <ChevronDown size={14} aria-hidden="true" />
                      </Menu.Trigger>
                      <Menu.Portal>
                        <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
                          <Menu.Popup className={`${popupSurface} min-w-48 p-1.5`}>
                            <Menu.Item
                              onClick={() => setAddingMarketplace(true)}
                              className={popupOption}
                            >
                              <Plus size={15} aria-hidden="true" className="text-muted" />
                              Add marketplace
                            </Menu.Item>
                            <Menu.Item onClick={() => flow.add()} className={popupOption}>
                              <Server size={15} aria-hidden="true" className="text-muted" />
                              Add MCP server
                            </Menu.Item>
                          </Menu.Popup>
                        </Menu.Positioner>
                      </Menu.Portal>
                    </Menu.Root>
                  </div>
                  <div
                    role="tablist"
                    aria-label="Plugin catalog"
                    className="flex items-center gap-2"
                  >
                    <button
                      type="button"
                      role="tab"
                      id="jian-plugins-tab"
                      aria-selected={activeTab === 'jian'}
                      aria-controls="jian-plugins-panel"
                      onClick={() => changeTab('jian')}
                      className={`h-10 rounded-full px-5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent ${activeTab === 'jian' ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover hover:text-ink'}`}
                    >
                      Jian
                    </button>
                    {hasPersonalMarketplaces ? (
                      <button
                        type="button"
                        role="tab"
                        id="personal-plugins-tab"
                        aria-selected={activeTab === 'personal'}
                        aria-controls="personal-plugins-panel"
                        onClick={() => changeTab('personal')}
                        className={`h-10 rounded-full px-5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent ${activeTab === 'personal' ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover hover:text-ink'}`}
                      >
                        Personal
                      </button>
                    ) : null}
                    {hasMcpServers ? (
                      <button
                        type="button"
                        role="tab"
                        id="mcp-plugins-tab"
                        aria-selected={activeTab === 'mcp'}
                        aria-controls="mcp-plugins-panel"
                        onClick={() => changeTab('mcp')}
                        className={`h-10 rounded-full px-5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent ${activeTab === 'mcp' ? 'bg-glass-press text-ink' : 'text-muted hover:bg-glass-hover hover:text-ink'}`}
                      >
                        MCP
                      </button>
                    ) : null}
                  </div>
                </div>
              }
            >
              {failure ? (
                <Trouble
                  error={messageOf(failure)}
                  onRetry={() => {
                    void plugins.refetch();
                    void accounts.refetch();
                    void mcp.refetch();
                  }}
                />
              ) : null}
              {loading ? (
                <PluginsSkeleton />
              ) : (
                <div className="grid gap-6 animate-[preview-in_180ms_ease-out] motion-reduce:animate-none">
                  {activeTab === 'jian' ? (
                    <div
                      role="tabpanel"
                      id="jian-plugins-panel"
                      aria-labelledby="jian-plugins-tab"
                      className="grid gap-8"
                    >
                      {connected.length > 0 ? (
                        <PluginRows label="Installed">{rows(connected)}</PluginRows>
                      ) : null}
                      {available.length > 0 ? (
                        <PluginRows label="Available">{rows(available)}</PluginRows>
                      ) : null}
                      {plugins.data && shown.length === 0 ? (
                        <Empty>
                          {needle ? 'No plugin matches.' : 'This gateway offers no plugin.'}
                        </Empty>
                      ) : null}
                    </div>
                  ) : null}
                  {activeTab === 'mcp' ? (
                    <div role="tabpanel" id="mcp-plugins-panel" aria-labelledby="mcp-plugins-tab">
                      {servers.length > 0 ? (
                        <PluginRows label="MCP servers">
                          {servers.map((server) => {
                            const [label, tone] = standing[server.status];
                            return (
                              <PluginRow
                                key={server.id}
                                mark="mcp"
                                name={server.name}
                                description={server.url ?? server.command ?? ''}
                                byline="MCP server"
                                native={false}
                                badge={<RowBadge tone={tone}>{label}</RowBadge>}
                                onOpen={() => open(`${MCP_PREFIX}${server.id}`)}
                              />
                            );
                          })}
                        </PluginRows>
                      ) : (
                        <Empty>{needle ? 'No MCP server matches.' : 'No MCP servers.'}</Empty>
                      )}
                    </div>
                  ) : null}
                  {activeTab === 'personal' || addingMarketplace ? (
                    <div
                      role={activeTab === 'personal' ? 'tabpanel' : undefined}
                      id={activeTab === 'personal' ? 'personal-plugins-panel' : undefined}
                    >
                      <MarketplaceBrowser
                        url={gatewayUrl}
                        thisMachineId={thisMachineId}
                        navigationEntryKey={navigationEntryKey}
                        flow={flow}
                        adding={addingMarketplace}
                        showContent={activeTab === 'personal'}
                        query={query}
                        category={category}
                        onOpenMarketplace={(id) => open(`${MARKETPLACE_PREFIX}${id}`)}
                        onOpenMarketplacePlugin={(id, name) =>
                          open(marketplacePluginPlace(id, name))
                        }
                        onAddingChange={(open) => {
                          setAddingMarketplace(open);
                          if (!open && !hasPersonalMarketplaces) setTab('jian');
                        }}
                      />
                    </div>
                  ) : null}
                </div>
              )}
              {openServer ? (
                <McpServerDialog
                  open
                  server={openServer}
                  actions={flow.actionsOf(openServer)}
                  onOpenChange={(open) => {
                    if (!open) setOpenId(null);
                  }}
                />
              ) : null}
            </Page>
          )}
          <ConfirmDialog
            open={leaver !== undefined}
            title={`Disconnect ${plugins.data?.items.find(({ id }) => id === leaver?.plugin)?.name ?? 'the plugin'}?`}
            text="No agent will have its tools any more, and what it was connected with is removed from this computer. You can connect again."
            action="Disconnect"
            busy={disconnect.isPending}
            onConfirm={() => {
              if (leaver) disconnect.mutate(leaver.id, { onSuccess: () => setLeaving(null) });
            }}
            onOpenChange={(open) => {
              if (!open) setLeaving(null);
            }}
          />
        </>
      )}
    </McpFlow>
  );
}

function PluginsSkeleton() {
  return (
    <div role="status" aria-label="Loading plugins" aria-busy="true" className="grid gap-8">
      <span className="sr-only">Loading plugins…</span>
      <div aria-hidden="true" className="grid gap-3 motion-safe:animate-pulse">
        <div className="h-4 w-24 rounded bg-glass-press" />
        <div className="@container">
          <div className="grid grid-cols-2 gap-x-10 @max-[44rem]:grid-cols-1">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="grid gap-2 border-b border-glass-edge py-3">
                <div className="h-3 w-1/3 rounded bg-glass-press" />
                <div className="h-3 w-4/5 rounded bg-glass-press" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
