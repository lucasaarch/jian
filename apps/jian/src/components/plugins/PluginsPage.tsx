import type { PluginView } from '@jian/protocol';
import { Plus, Server } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useMcpServers } from '../../hooks/useMcp';
import {
  sharedAccount,
  useConnectWait,
  usePluginActions,
  usePlugins,
} from '../../hooks/usePlugins';
import type { McpServerView } from '../../lib/mcpServer';
import { MCP_PREFIX } from '../../lib/places';
import { openLink, webAddress } from '../../platform/openExternalUrl';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { McpFlow } from '../settings/McpFlow';
import { McpLoginDialog } from '../settings/McpLoginDialog';
import { Empty, Trouble } from '../settings/parts';
import { MarketplaceBrowser } from './MarketplaceBrowser';
import { McpServerDialog } from './McpServerDialog';
import { PluginDialog } from './PluginDialog';
import { PluginRow, PluginRows, RowBadge } from './PluginRow';

/** How an MCP server stands, in the words and colour of its row. */
const standing: Record<McpServerView['status'], [string, 'good' | 'bad' | 'quiet']> = {
  connected: ['Connected', 'good'],
  checking: ['Checking…', 'quiet'],
  needsSignIn: ['Needs sign-in', 'quiet'],
  failed: ['Not connected', 'bad'],
};

/**
 * What the agents can use, in the conversation's place: the plugins Jian provides and the MCP
 * servers the owner added, which are plugins too. Each is on for every agent once it is there; an
 * agent's own settings turn one off for that agent.
 */
export function PluginsPage({
  gatewayUrl,
  plugin: routed,
  onOpenPlugin,
}: {
  gatewayUrl: string;
  /** The plugin whose dialog the route holds open; `mcp:<account>` for an MCP server. */
  plugin?: string;
  /** Tells the route a dialog opened or closed, so the sidebar and Back follow it. */
  onOpenPlugin?: (id: string | null) => void;
}) {
  const { plugins, accounts } = usePlugins(gatewayUrl);
  const mcp = useMcpServers(gatewayUrl);
  const { connect, start, disconnect } = usePluginActions(gatewayUrl);
  const [query, setQuery] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const openId = routed ?? local;
  const setOpenId = (id: string | null) => {
    setLocal(id);
    onOpenPlugin?.(id);
  };
  const [leaving, setLeaving] = useState<string | null>(null);
  // A plugin that signs in on its service's page, while the person is there.
  const [signing, setSigning] = useState<{ plugin: PluginView; accountRef: string } | null>(null);
  const waiting = useConnectWait(
    gatewayUrl,
    signing && { plugin: signing.plugin.id, accountRef: signing.accountRef },
    () => {
      toast.success(`${signing?.plugin.name ?? 'The plugin'} is connected.`);
      setSigning(null);
    },
  );

  const accountOf = (id: string) => sharedAccount(accounts.data, id);
  const needle = query.trim().toLowerCase();
  const matches = (...words: (string | null)[]) => words.join(' ').toLowerCase().includes(needle);
  // MCP servers are added with their own form, not connected as the `mcp` plugin.
  const shown = (plugins.data?.items ?? [])
    .filter(({ id }) => id !== 'mcp')
    .filter(({ name, description }) => matches(name, description));
  // An agent's own server is listed in that agent's settings.
  const servers = (mcp.data ?? [])
    .filter(({ scope }) => scope.type === 'shared')
    .filter(({ name, url, command }) => matches(name, url, command));
  const connected = shown.filter(({ id }) => accountOf(id));
  const available = shown.filter(({ id }) => !accountOf(id));
  const loading = plugins.isPending || accounts.isPending || mcp.isPending;
  const failure = plugins.error ?? accounts.error ?? mcp.error;
  const opened = plugins.data?.items.find(({ id }) => id === openId);
  const openServer = openId?.startsWith(MCP_PREFIX)
    ? mcp.data?.find(({ id }) => `${MCP_PREFIX}${id}` === openId)
    : undefined;
  const leaver = accounts.data?.find(({ id }) => id === leaving);

  const open = (id: string) => {
    connect.reset();
    start.reset();
    setOpenId(id);
  };
  const rows = (list: typeof shown) =>
    list.map((plugin) => (
      <PluginRow
        key={plugin.id}
        mark={plugin.id}
        name={plugin.name}
        description={plugin.description}
        badge={accountOf(plugin.id) ? <RowBadge>Connected</RowBadge> : null}
        onOpen={() => open(plugin.id)}
      />
    ));
  const connectOpened = (plugin: PluginView, settings: Record<string, string>) => {
    if (plugin.connectFields.length > 0) return connect.mutate({ plugin, settings });
    start.mutate(plugin, {
      onSuccess: ({ openUrl, accountRef }) => {
        const address = webAddress(openUrl);
        if (address) void openLink(address);
        setOpenId(null);
        setSigning({ plugin, accountRef });
      },
    });
  };

  return (
    <McpFlow gatewayUrl={gatewayUrl}>
      {(flow) => (
        <Page
          title="Plugins"
          intro="What your agents can use. An installed plugin is on for every agent; turn it off for one in that agent's settings, under Plugins."
          toolbar={
            <>
              <SearchField label="Search plugins" value={query} onChange={setQuery} />
              <ActionMenu
                label="Add"
                icon={Plus}
                tooltip
                actions={[
                  {
                    label: 'Add marketplace',
                    icon: Plus,
                    onSelect: () =>
                      document
                        .getElementById('marketplaces')
                        ?.scrollIntoView({ behavior: 'smooth' }),
                  },
                  { label: 'Add MCP server', icon: Server, onSelect: () => flow.add() },
                ]}
              />
            </>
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
            <div className="grid gap-8 animate-[preview-in_180ms_ease-out] motion-reduce:animate-none">
              {connected.length + servers.length > 0 ? (
                <PluginRows label="Installed">
                  {rows(connected)}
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
              ) : null}
              {available.length > 0 ? (
                <PluginRows label="Available">{rows(available)}</PluginRows>
              ) : null}
              {plugins.data && shown.length + servers.length === 0 ? (
                <Empty>{needle ? 'No plugin matches.' : 'This gateway offers no plugin.'}</Empty>
              ) : null}
              <div id="marketplaces">
                <MarketplaceBrowser
                  url={gatewayUrl}
                  flow={flow}
                  openInstallId={
                    openId?.startsWith('install:') ? openId.slice('install:'.length) : null
                  }
                  onOpenInstall={(id) => setOpenId(id ? `install:${id}` : null)}
                />
              </div>
            </div>
          )}

          {opened ? (
            <PluginDialog
              open
              plugin={opened}
              account={accountOf(opened.id)}
              busy={connect.isPending || start.isPending}
              error={connect.error ?? start.error}
              onConnect={(settings) => connectOpened(opened, settings)}
              onDisconnect={(account) => {
                setOpenId(null);
                setLeaving(account.id);
              }}
              onOpenChange={(open) => {
                if (!open) setOpenId(null);
              }}
            />
          ) : null}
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
          <McpLoginDialog
            open={signing !== null}
            name={signing?.plugin.name ?? ''}
            failure={waiting.failure}
            onOpenChange={(open) => {
              if (!open) setSigning(null);
            }}
          />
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
        </Page>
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
